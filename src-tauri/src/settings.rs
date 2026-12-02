use serde_json::{json, Value};
use std::{
    env, fs,
    io::Write,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

const CONFIG_ENV: &str = "WAFFO_CONFIG_DIR";
const SETTINGS_FILE: &str = "desktop-settings.json";

pub struct Settings {
    pub values: Mutex<Value>,
    path: PathBuf,
}

fn resolve_directory(path: &Path) -> Option<PathBuf> {
    let mut normalized = PathBuf::new();
    for part in std::path::absolute(path).ok()?.components() {
        match part {
            Component::ParentDir => {
                if normalized.file_name().is_some() {
                    normalized.pop();
                }
            }
            _ => normalized.push(part),
        }
    }
    Some(normalized)
}

pub fn config_directory(home: &Path) -> PathBuf {
    if let Some(inherited) = env::var_os(CONFIG_ENV) {
        if !inherited.is_empty() {
            if let Some(directory) = resolve_directory(Path::new(&inherited)) {
                return directory;
            }
        }
        return home.join(".waffo-pancake");
    }
    #[cfg(target_os = "macos")]
    {
        let shell = env::var_os("SHELL")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute());
        let shell = shell.as_deref().unwrap_or_else(|| Path::new("/bin/zsh"));
        if let Some(path) = login_shell_directory(shell, home) {
            return path;
        }
    }
    home.join(".waffo-pancake")
}

#[cfg(target_os = "macos")]
fn login_shell_directory(shell: &Path, home: &Path) -> Option<PathBuf> {
    use std::{
        io::Read,
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    // Finder does not inherit shell exports. Keep shell output and prompts off the app streams.
    let output = tempfile::NamedTempFile::new().ok()?;
    let mut child = Command::new(shell)
        .args([
            "-ilc",
            "/usr/bin/printenv WAFFO_CONFIG_DIR > \"$PANCAKE_CONFIG_QUERY\"",
        ])
        .env("PANCAKE_CONFIG_QUERY", output.path())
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
    let mut value = String::new();
    output
        .reopen()
        .ok()?
        .take(4097)
        .read_to_string(&mut value)
        .ok()?;
    let value = value.strip_suffix('\n').filter(|value| !value.is_empty())?;
    if value.len() > 4096 || value.contains('\0') {
        return None;
    }
    resolve_directory(&home.join(value))
}

impl Settings {
    pub fn load(directory: &Path, legacy: Option<&Path>) -> Self {
        let path = directory.join(SETTINGS_FILE);
        let mut values = read_values(&path).unwrap_or_else(|| {
            let mut preferences = json!({});
            if fs::symlink_metadata(&path)
                .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
            {
                if let Some(previous) = legacy.and_then(read_values) {
                    for key in ["language", "showAmount", "petSizePercent", "petSize"] {
                        if let Some(value) = previous.get(key) {
                            preferences[key] = value.clone();
                        }
                    }
                    if preferences != json!({}) {
                        let _ = write_values(&path, &preferences);
                    }
                }
            }
            preferences
        });
        if let Some(values) = values.as_object_mut() {
            values.remove("directory");
        }
        Self {
            path,
            values: Mutex::new(values),
        }
    }

    pub fn save(&self, key: &str, value: Value) -> Result<(), String> {
        let mut current = self.values.lock().map_err(|_| "Settings unavailable")?;
        let mut next = current.clone();
        next[key] = value;
        write_values(&self.path, &next).map_err(|_| "Cannot save settings")?;
        *current = next;
        Ok(())
    }
}

fn read_values(path: &Path) -> Option<Value> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 65536 {
        return None;
    }
    serde_json::from_slice::<Value>(&fs::read(path).ok()?)
        .ok()
        .filter(Value::is_object)
}

fn write_values(path: &Path, values: &Value) -> std::io::Result<()> {
    let directory = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut create = fs::DirBuilder::new();
    create.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        create.mode(0o700);
    }
    create.create(directory)?;
    if !fs::symlink_metadata(directory)?.is_dir() {
        return Err(std::io::ErrorKind::InvalidInput.into());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    temporary.write_all(values.to_string().as_bytes())?;
    temporary.as_file().sync_all()?;
    temporary.persist(path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_a_relative_config_directory_without_requiring_it_to_exist() {
        let relative = Path::new("profiles")
            .join("unused")
            .join("..")
            .join("merchant one");
        assert_eq!(
            resolve_directory(&relative).unwrap(),
            env::current_dir()
                .unwrap()
                .join("profiles")
                .join("merchant one"),
        );
    }

    #[test]
    fn preferences_migrate_to_the_cli_directory_and_do_not_overwrite_credentials() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("shared");
        fs::create_dir(&directory).unwrap();
        let credentials = directory.join("config.json");
        fs::write(&credentials, br#"{"configVersion":2}"#).unwrap();
        let legacy = root.path().join("settings.json");
        fs::write(
            &legacy,
            r#"{"directory":"old","petSizePercent":160,"language":"en"}"#,
        )
        .unwrap();

        let settings = Settings::load(&directory, Some(&legacy));
        assert_eq!(
            *settings.values.lock().unwrap(),
            json!({"petSizePercent":160,"language":"en"})
        );
        settings.save("showAmount", json!(false)).unwrap();
        assert_eq!(fs::read(&credentials).unwrap(), br#"{"configVersion":2}"#);
        assert_eq!(
            read_values(&directory.join(SETTINGS_FILE)).unwrap(),
            json!({"petSizePercent":160,"language":"en","showAmount":false}),
        );
        fs::write(&legacy, r#"{"language":"zh"}"#).unwrap();
        assert_eq!(
            Settings::load(&directory, Some(&legacy))
                .values
                .into_inner()
                .unwrap()["language"],
            "en"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn login_shell_supplies_the_exported_directory_independently_of_startup_output() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let shell = home.path().join("test-shell");
        fs::write(
            &shell,
            "#!/bin/sh\nexport ZDOTDIR=\"$PWD\"\nexec /bin/zsh \"$@\"\n",
        )
        .unwrap();
        fs::write(
            home.path().join(".zshrc"),
            "echo startup-output\nexport WAFFO_CONFIG_DIR='shared merchant'\n",
        )
        .unwrap();
        fs::set_permissions(&shell, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            login_shell_directory(&shell, home.path()).unwrap(),
            resolve_directory(&home.path().join("shared merchant")).unwrap(),
        );
    }
}
