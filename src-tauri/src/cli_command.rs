use std::{
    env,
    ffi::OsStr,
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};

const CLI_OVERRIDE: &str = "PANCAKE_CLI_PATH";
#[cfg(windows)]
const CLI_NAMES: &[&str] = &["pancake.exe", "pancake.cmd"];
#[cfg(not(windows))]
const CLI_NAMES: &[&str] = &["pancake"];
#[cfg(windows)]
const NODE_NAME: &str = "node.exe";
#[cfg(not(windows))]
const NODE_NAME: &str = "node";

pub fn command(_home: &Path, watcher: &Path) -> io::Result<Command> {
    let override_path = env::var_os(CLI_OVERRIDE).filter(|path| !path.is_empty());
    let mut paths = absolute_paths(env::var_os("PATH").as_deref());
    #[cfg(target_os = "macos")]
    {
        // Finder's PATH can be missing both the npm shim and the Node it invokes.
        if (override_path.is_none() && find_cli(&paths).is_none())
            || !paths.iter().any(|dir| runnable(&dir.join(NODE_NAME)))
        {
            let shell = env::var_os("SHELL")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| PathBuf::from("/bin/zsh"));
            if let Some(shell_path) = login_shell_path(&shell, _home) {
                let mut shell_paths = absolute_paths(Some(&shell_path));
                shell_paths.append(&mut paths);
                paths = shell_paths;
            }
        }
        paths.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    #[cfg(windows)]
    {
        paths.extend(
            [
                absolute_env_directory("APPDATA").map(|dir| dir.join("npm")),
                absolute_env_directory("PNPM_HOME"),
                absolute_env_directory("ProgramFiles").map(|dir| dir.join("nodejs")),
            ]
            .into_iter()
            .flatten(),
        );
    }
    build_command(override_path.as_deref(), &paths, watcher)
}

fn absolute_paths(value: Option<&OsStr>) -> Vec<PathBuf> {
    value.map_or_else(Vec::new, |value| {
        env::split_paths(value)
            .filter(|path| path.is_absolute())
            .collect()
    })
}

#[cfg(windows)]
fn absolute_env_directory(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

fn runnable(path: &Path) -> bool {
    let Ok(metadata) = fs::metadata(path) else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(windows)]
    {
        path.extension().is_some_and(|extension| {
            extension.eq_ignore_ascii_case("exe") || extension.eq_ignore_ascii_case("cmd")
        })
    }
}

fn find_cli(paths: &[PathBuf]) -> Option<PathBuf> {
    paths.iter().find_map(|dir| {
        CLI_NAMES
            .iter()
            .map(|name| dir.join(name))
            .find(|path| runnable(path))
    })
}

fn build_command(
    override_path: Option<&OsStr>,
    paths: &[PathBuf],
    watcher: &Path,
) -> io::Result<Command> {
    let cli = match override_path {
        Some(path) => {
            let path = PathBuf::from(path);
            if !path.is_absolute() || !runnable(&path) {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "PANCAKE_CLI_PATH must name an absolute Pancake CLI executable",
                ));
            }
            path
        }
        None => find_cli(paths)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "Pancake CLI was not found"))?,
    };
    let node = paths
        .iter()
        .map(|path| path.join(NODE_NAME))
        .find(|path| runnable(path))
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::NotFound, "The Node.js runtime was not found")
        })?;
    let path = env::join_paths(paths)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    let mut command = Command::new(node);
    command.env("PATH", path).arg(watcher).arg(cli);
    Ok(command)
}

#[cfg(target_os = "macos")]
fn login_shell_path(shell: &Path, home: &Path) -> Option<std::ffi::OsString> {
    use std::{
        ffi::OsString,
        io::Read,
        os::unix::ffi::OsStringExt,
        process::Stdio,
        thread,
        time::{Duration, Instant},
    };

    let output = tempfile::NamedTempFile::new().ok()?;
    let mut child = Command::new(shell)
        .args(["-ilc", "/usr/bin/printenv PATH > \"$PANCAKE_PATH_QUERY\""])
        .env("PANCAKE_PATH_QUERY", output.path())
        .current_dir(home)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(Some(_)) => return None,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    const PATH_LIMIT: u64 = 32768;
    let mut value = Vec::new();
    output
        .reopen()
        .ok()?
        .take(PATH_LIMIT + 1)
        .read_to_end(&mut value)
        .ok()?;
    if value.pop() != Some(b'\n')
        || value.is_empty()
        || value.len() as u64 >= PATH_LIMIT
        || value.contains(&0)
    {
        return None;
    }
    Some(OsString::from_vec(value))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake_cli(dir: &Path, name: &str) -> PathBuf {
        let file = dir.join(name);
        fs::write(&file, b"fixture").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        file
    }

    #[test]
    fn launches_the_pet_watcher_with_an_absolute_cli() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let name = CLI_NAMES[CLI_NAMES.len() - 1];
        let path = fake_cli(second.path(), name);
        let node = fake_cli(first.path(), NODE_NAME);
        let watcher = first.path().join("watcher/index.mjs");
        let paths = vec![first.path().to_path_buf(), second.path().to_path_buf()];
        let command = build_command(None, &paths, &watcher).unwrap();
        assert_eq!(Path::new(command.get_program()), node);
        assert!(command
            .get_args()
            .eq([watcher.as_os_str(), path.as_os_str()]));
        let override_path = fake_cli(first.path(), name);
        let command = build_command(Some(override_path.as_os_str()), &paths, &watcher).unwrap();
        assert!(command
            .get_args()
            .eq([watcher.as_os_str(), override_path.as_os_str()]));
    }

    #[test]
    fn ignores_relative_search_paths_and_rejects_relative_override() {
        let directory = tempfile::tempdir().unwrap();
        let path = env::join_paths([Path::new("."), directory.path()]).unwrap();
        assert_eq!(absolute_paths(Some(&path)), [directory.path()]);
        let error = build_command(
            Some(OsStr::new(CLI_NAMES[0])),
            &[],
            Path::new("watcher.mjs"),
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::NotFound);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_login_shell_path_separately_from_shell_output() {
        let directory = tempfile::tempdir().unwrap();
        let shell = fake_cli(directory.path(), "shell");
        fs::write(
            &shell,
            concat!(
                "#!/bin/sh\n",
                "printf 'startup message\\n'\n",
                "printf '%s\\n' '/opt/pancake bin:/usr/bin' > \"$PANCAKE_PATH_QUERY\"\n",
            ),
        )
        .unwrap();
        let path = login_shell_path(&shell, directory.path()).unwrap();
        assert_eq!(
            absolute_paths(Some(&path)),
            [Path::new("/opt/pancake bin"), Path::new("/usr/bin")]
        );
    }
}
