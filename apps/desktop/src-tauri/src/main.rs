#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod cli_command;
mod coin_shower;
mod export_pet;
#[cfg(any(target_os = "macos", windows))]
mod pet_pointer;
mod power;
mod presentation;
mod settings;
mod size_controls;
mod sound;

use serde_json::{json, Value};
use settings::Settings;
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, ChildStdin, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Condvar, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    Emitter, LogicalPosition, Manager,
};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct ProcessState {
    child: Option<Child>,
    input: Option<ChildStdin>,
    directory: PathBuf,
    state: Option<Value>,
    operation: Option<Value>,
    ready: bool,
    epoch: u64,
    presentation: Option<bool>,
    offer: Option<CelebrationOffer>,
    persisting: Option<String>,
}

struct CelebrationOffer {
    id: String,
    generation: u64,
    expires_at: u64,
    awaiting_visual: bool,
}

impl CelebrationOffer {
    fn matches(&self, delivery_id: &str, generation: u64, now_ms: u128) -> bool {
        self.id == delivery_id
            && self.generation == generation
            && now_ms <= u128::from(self.expires_at)
    }
}

#[cfg(test)]
mod presentation_tests {
    use super::{CelebrationOffer, ProcessState};

    fn offer() -> CelebrationOffer {
        CelebrationOffer {
            id: "active-delivery".into(),
            generation: 5,
            expires_at: 2000,
            awaiting_visual: false,
        }
    }

    #[test]
    fn an_offer_requires_its_own_delivery_generation_and_deadline() {
        let offer = offer();
        assert!(offer.matches("active-delivery", 5, 2000));
        assert!(!offer.matches("other-delivery", 5, 2000));
        assert!(!offer.matches("active-delivery", 4, 2000));
        assert!(!offer.matches("active-delivery", 5, 2001));
    }

    #[test]
    fn delivery_waits_for_a_matching_unexpired_visual_confirmation() {
        let mut state = ProcessState {
            offer: Some(offer()),
            ..Default::default()
        };
        let no_effect = || panic!("sound should not be requested");
        assert_eq!(
            state.present_offer("active-delivery", 5, 1999, true, no_effect),
            None
        );
        assert_eq!(
            state.present_offer("active-delivery", 5, 1999, false, no_effect),
            Some(false)
        );
        assert_eq!(
            state.present_offer("active-delivery", 5, 1999, false, no_effect),
            None
        );
        assert_eq!(
            state.present_offer("other-delivery", 5, 2000, true, no_effect),
            None
        );
        assert_eq!(
            state.present_offer("active-delivery", 4, 2000, true, no_effect),
            None
        );
        assert_eq!(
            state.present_offer("active-delivery", 5, 2001, true, no_effect),
            None
        );
        assert_eq!(
            state.present_offer("active-delivery", 5, 2000, true, || {}),
            Some(true)
        );
        assert_eq!(
            state.present_offer("active-delivery", 5, 2000, true, no_effect),
            None
        );
    }

    #[test]
    fn validation_does_not_play_sound_or_consume_the_offer() {
        let mut state = ProcessState {
            offer: Some(offer()),
            ..Default::default()
        };
        assert_eq!(
            state.present_offer("active-delivery", 5, 2000, false, || panic!(
                "validation must be silent"
            )),
            Some(false)
        );
        assert!(state.offer.is_some());
    }
}

impl ProcessState {
    fn write_message(&mut self, message: Value) -> Result<(), String> {
        let line = message.to_string() + "\n";
        let input = self.input.as_mut().ok_or("Connector is not running")?;
        input
            .write_all(line.as_bytes())
            .and_then(|_| input.flush())
            .map_err(|_| "Connector is not running".into())
    }

    fn update_presentation(&mut self, visible: bool) -> Result<(), String> {
        if self.presentation != Some(visible) {
            self.write_message(
                json!({ "version": 1, "type": "presentation", "visible": visible }),
            )?;
            self.presentation = Some(visible);
        }
        Ok(())
    }

    fn present_offer(
        &mut self,
        delivery_id: &str,
        generation: u64,
        now_ms: u128,
        visual_started: bool,
        play_sound: impl FnOnce(),
    ) -> Option<bool> {
        let offer = self.offer.as_mut()?;
        if offer.awaiting_visual != visual_started
            || !offer.matches(delivery_id, generation, now_ms)
        {
            return None;
        }
        if !visual_started {
            offer.awaiting_visual = true;
            return Some(false);
        }
        self.offer = None;
        play_sound();
        Some(true)
    }
}
struct Connector {
    process: Mutex<ProcessState>,
    persistence_finished: Condvar,
    exiting: AtomicBool,
    exit_ready: AtomicBool,
    stopping: AtomicBool,
    #[cfg(windows)]
    job: Mutex<Option<std::os::windows::io::OwnedHandle>>,
}
impl Connector {
    fn send(&self, kind: &str, directory: Option<&str>) -> Result<(), String> {
        let mut state = self.process.lock().map_err(|_| "Connector unavailable")?;
        state.write_message(json!({ "version": 1, "type": kind, "directory": directory,
            "environment": if kind == "environment" { directory } else { None } }))
    }
    fn stop(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        #[cfg(windows)]
        let _job = self.job.lock().ok().and_then(|mut job| job.take());
        let child = self.process.lock().ok().and_then(|mut state| {
            state.epoch += 1;
            state.input.take();
            state.offer = None;
            state.persisting = None;
            state.child.take()
        });
        if let Some(mut child) = child {
            let deadline = Instant::now() + Duration::from_millis(350);
            while Instant::now() < deadline {
                if child.try_wait().is_ok_and(|status| status.is_some()) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn wait_for_persistence(&self) {
        if let Ok(state) = self.process.lock() {
            drop(self.persistence_finished.wait_timeout_while(
                state,
                Duration::from_millis(1500),
                |state| state.persisting.is_some(),
            ));
        }
    }
}

fn pet_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let visible = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let settings = app.state::<Settings>().values.lock().unwrap().clone();
    let amount = settings["showAmount"].as_bool().unwrap_or(true);
    let en = settings["language"] == "en";
    let (environment, busy) = {
        let connector = app.state::<Connector>();
        let state = connector.process.lock().unwrap();
        (
            state
                .state
                .as_ref()
                .and_then(|v| v["context"]["environment"].as_str())
                .map(str::to_owned),
            state
                .operation
                .as_ref()
                .is_some_and(|v| v["status"] == "pending"),
        )
    };
    let visibility = MenuItem::with_id(
        app,
        "visibility",
        if visible {
            if en {
                "Hide pet"
            } else {
                "隐藏宠物"
            }
        } else {
            if en {
                "Show pet"
            } else {
                "显示宠物"
            }
        },
        true,
        None::<&str>,
    )?;
    let size_menu = MenuItem::with_id(
        app,
        "adjust-size",
        size_controls::title(en),
        true,
        None::<&str>,
    )?;
    let amounts = CheckMenuItem::with_id(
        app,
        "amount",
        if en { "Show amounts" } else { "显示金额" },
        true,
        amount,
        None::<&str>,
    )?;
    let preview = MenuItem::with_id(
        app,
        "preview",
        if en { "Coin shower" } else { "撒金币" },
        true,
        None::<&str>,
    )?;
    let mode = MenuItem::with_id(
        app,
        "mode",
        mode_label(environment.as_deref(), en),
        !busy && mode_target(environment.as_deref()).is_some(),
        None::<&str>,
    )?;
    let language = MenuItem::with_id(
        app,
        "language",
        if en {
            "Language: English (switch to Chinese)"
        } else {
            "语言：中文（切换为英文）"
        },
        true,
        None::<&str>,
    )?;
    let details = MenuItem::with_id(
        app,
        "details",
        if en {
            "Connection details"
        } else {
            "连接详情"
        },
        true,
        None::<&str>,
    )?;
    let export = MenuItem::with_id(
        app,
        "export",
        if en {
            "Export Codex skin"
        } else {
            "导出 Codex 皮肤"
        },
        true,
        None::<&str>,
    )?;
    let exit = MenuItem::with_id(
        app,
        "quit",
        if en { "Quit" } else { "退出" },
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    Menu::with_items(
        app,
        &[
            &visibility,
            &size_menu,
            &amounts,
            &preview,
            &separator,
            &mode,
            &language,
            &details,
            &export,
            &exit,
        ],
    )
}

fn mode_target(environment: Option<&str>) -> Option<&'static str> {
    match environment {
        Some("test") => Some("prod"),
        Some("prod") => Some("test"),
        _ => None,
    }
}

fn mode_label(environment: Option<&str>, en: bool) -> &'static str {
    match (environment, en) {
        (Some("test"), false) => "模式：测试（切换为正式）",
        (Some("prod"), false) => "模式：正式（切换为测试）",
        (Some("test"), true) => "Mode: Test (switch to Production)",
        (Some("prod"), true) => "Mode: Production (switch to Test)",
        (_, false) => "模式：未连接",
        (_, true) => "Mode: Not connected",
    }
}

#[cfg(test)]
mod menu_tests {
    use super::{mode_label, mode_target};

    #[test]
    fn mode_switch_requires_verified_context_and_labels_its_actual_target() {
        assert_eq!(mode_target(None), None);
        assert_eq!(mode_target(Some("unknown")), None);
        assert_eq!(mode_target(Some("test")), Some("prod"));
        assert_eq!(mode_target(Some("prod")), Some("test"));
        assert!(mode_label(Some("test"), false).contains("切换为正式"));
        assert!(mode_label(Some("prod"), true).contains("switch to Test"));
        assert!(!mode_label(Some("prod"), false).contains("Production"));
        assert!(!mode_label(None, true).contains("Production"));
    }
}

fn refresh_menu(app: &tauri::AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id("pancake"), pet_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

#[tauri::command]
async fn open_menu(app: tauri::AppHandle, x: f64, y: f64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let window = app.get_webview_window("main").ok_or("Window unavailable")?;
        let _ = window.set_focus();
        let menu = pet_menu(&app).map_err(|_| "Menu unavailable")?;
        let scale = window.scale_factor().map_err(|_| "Window unavailable")?;
        let size = window
            .inner_size()
            .map_err(|_| "Window unavailable")?
            .to_logical::<f64>(scale);
        window
            .popup_menu_at(
                &menu,
                LogicalPosition::new(x.clamp(0.0, size.width), y.clamp(0.0, size.height)),
            )
            .map_err(|_| "Menu unavailable".to_string())
    })
    .await
    .map_err(|_| "Menu unavailable".to_string())?
}

fn show_pet_window(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.show()?;
    #[cfg(any(target_os = "macos", windows))]
    pet_pointer::refresh_soon(window);
    Ok(())
}

fn hide_pet(app: &tauri::AppHandle) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("Window unavailable")?;
    window.hide().map_err(|_| "Cannot hide pet")?;
    coin_shower::update_presentation(app, false);
    size_controls::hide(app)
}

#[tauri::command]
fn report_presentation(window: tauri::WebviewWindow, renderer_visible: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Pet window required".into());
    }
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let visible = renderer_visible && coin_shower::native_visible(&target);
            coin_shower::update_presentation(target.app_handle(), visible);
        })
        .map_err(|_| "Pet window unavailable".into())
}

#[tauri::command]
async fn present_celebration(
    window: tauri::WebviewWindow,
    delivery_id: String,
    generation: u64,
    visual_started: bool,
) -> Result<Option<bool>, String> {
    if window.label() != "main" {
        return Err("Pet window required".into());
    }
    let app = window.app_handle().clone();
    let path = visual_started.then(|| coin_sound_path(&app)).flatten();
    let (respond, mut result) = tauri::async_runtime::channel(1);
    app.run_on_main_thread(move || {
        let started =
            present_native_celebration(&window, delivery_id, generation, visual_started, path);
        let _ = respond.try_send(started);
    })
    .map_err(|_| "Pet window unavailable")?;
    Ok(result.recv().await.flatten())
}

fn present_native_celebration(
    window: &tauri::WebviewWindow,
    delivery_id: String,
    generation: u64,
    visual_started: bool,
    sound_path: Option<PathBuf>,
) -> Option<bool> {
    let connector = window.state::<Connector>();
    if !coin_shower::native_visible(window) {
        coin_shower::update_presentation(window.app_handle(), false);
        return None;
    }
    let mut state = connector.process.lock().ok()?;
    if state.presentation != Some(true) || state.input.is_none() {
        return None;
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
    let started = state.present_offer(
        &delivery_id,
        generation,
        now.as_millis(),
        visual_started,
        || {
            if let Some(path) = sound_path {
                let _ = sound::play(&path);
            }
        },
    )?;
    if started
        && state
            .write_message(json!({ "version": 1, "type": "presented", "deliveryId": delivery_id }))
            .is_ok()
    {
        state.persisting = Some(delivery_id);
    }
    Some(started)
}

fn menu_action(app: &tauri::AppHandle, id: &str) {
    let result: Result<(), String> = (|| {
        match id {
            "quit" => app.exit(0),
            "visibility" => {
                if let Some(window) = app.get_webview_window("main") {
                    if window.is_visible().unwrap_or(false) {
                        hide_pet(app)?;
                    } else {
                        show_pet_window(&window).map_err(|_| "Cannot show pet")?;
                        let _ = window.set_focus();
                    }
                }
            }
            "amount" => {
                let enabled = !app.state::<Settings>().values.lock().unwrap()["showAmount"]
                    .as_bool()
                    .unwrap_or(true);
                app.state::<Settings>().save("showAmount", json!(enabled))?;
                if !enabled {
                    coin_shower::hide_amounts(app);
                }
                let _ = app.emit("amount-setting", enabled);
            }
            "preview" => {
                let window = app.get_webview_window("main").ok_or("Window unavailable")?;
                show_pet_window(&window).map_err(|_| "Cannot show preview")?;
                window.set_focus().map_err(|_| "Cannot focus preview")?;
                app.emit("pet-action", "preview-celebration")
                    .map_err(|_| "Cannot preview celebration")?;
            }
            "mode" => {
                let target = {
                    let connector = app.state::<Connector>();
                    let state = connector
                        .process
                        .lock()
                        .map_err(|_| "Connector unavailable")?;
                    if state
                        .operation
                        .as_ref()
                        .is_some_and(|v| v["status"] == "pending")
                    {
                        return Err("Operation pending".into());
                    }
                    mode_target(
                        state
                            .state
                            .as_ref()
                            .and_then(|v| v["context"]["environment"].as_str()),
                    )
                    .ok_or("Environment unverified")?
                };
                app.state::<Connector>().send("environment", Some(target))?;
            }
            "language" => {
                let language = if app.state::<Settings>().values.lock().unwrap()["language"] == "en"
                {
                    "zh"
                } else {
                    "en"
                };
                app.state::<Settings>().save("language", json!(language))?;
                let _ = app.emit("language-setting", language);
                let _ = app.emit_to(
                    coin_shower::WINDOW,
                    "coin-shower-language-setting",
                    language,
                );
                if let Some(window) = app.get_webview_window(size_controls::WINDOW) {
                    let _ = window.set_title(size_controls::title(language == "en"));
                }
            }
            "details" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = show_pet_window(&window);
                }
                let _ = app.emit("pet-action", id);
            }
            "adjust-size" => size_controls::show(app)?,
            "export" => {
                let _ = app.emit("pet-action", id);
            }
            _ => {}
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = app.emit(
            "pet-error",
            "Unable to complete this action. Reconnect and try again.",
        );
    }
    refresh_menu(app);
}

#[tauri::command]
fn snapshot(
    connector: tauri::State<Connector>,
    settings: tauri::State<Settings>,
) -> Result<Value, String> {
    let preferences = settings
        .values
        .lock()
        .map_err(|_| "Settings unavailable")?
        .clone();
    let state = connector
        .process
        .lock()
        .map_err(|_| "Connector unavailable")?;
    Ok(
        json!({ "directory": state.directory, "state": state.state, "operation": state.operation,
        "showAmount": preferences["showAmount"].as_bool().unwrap_or(true),
        "language": if preferences["language"] == "en" { "en" } else { "zh" } }),
    )
}
#[tauri::command]
fn reconnect(app: tauri::AppHandle, connector: tauri::State<Connector>) -> Result<(), String> {
    if connector.exiting.load(Ordering::SeqCst) {
        return Err("Pancake Pet is exiting".into());
    }
    let (ready, directory) = {
        let mut state = connector
            .process
            .lock()
            .map_err(|_| "Connector unavailable")?;
        let exited = match state.child.as_mut() {
            Some(child) => child
                .try_wait()
                .map_err(|_| "Connector unavailable")?
                .is_some(),
            None => true,
        };
        (state.ready && !exited, state.directory.clone())
    };
    if ready && connector.send("reconnect", None).is_ok() {
        return Ok(());
    }
    connector.stop();
    connector.stopping.store(false, Ordering::SeqCst);
    connect(&app, directory);
    Ok(())
}
#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

fn coin_sound_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .resource_dir()
        .ok()
        .map(|directory| directory.join("audio/coins.wav"))
}

#[tauri::command]
fn play_coin_preview(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Pet window required".into());
    }
    let path = coin_sound_path(window.app_handle()).ok_or("Coin sound unavailable")?;
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            if coin_shower::native_visible(&target) {
                let _ = sound::play(&path);
            } else {
                coin_shower::update_presentation(target.app_handle(), false);
            }
        })
        .map_err(|_| "Coin sound unavailable".into())
}

#[tauri::command]
async fn export_skin(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let resources = app
        .path()
        .resource_dir()
        .map_err(|_| "Resources unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        export_pet::export(&resources, &PathBuf::from(path))
    })
    .await
    .map_err(|_| "Export failed")?
}

// Parentless native panels remain usable with a transparent always-on-top pet window.
#[tauri::command]
async fn choose_export(app: tauri::AppHandle) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(
                if app.state::<Settings>().values.lock().unwrap()["language"] == "en" {
                    "Export Pancake for Codex"
                } else {
                    "导出 Pancake 的 Codex 皮肤"
                },
            )
            .set_file_name("pancake-codex.zip")
            .add_filter("ZIP", &["zip"])
            .blocking_save_file()
            .map(|path| path.to_string())
    })
    .await
    .map_err(|_| "Export selection unavailable".into())
}

#[cfg(windows)]
fn contain_child(child: &Child) -> Result<std::os::windows::io::OwnedHandle, String> {
    use std::{
        mem::{size_of, zeroed},
        os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    };
    use windows_sys::Win32::System::JobObjects::*;
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err("Cannot manage connector process".into());
        }
        let handle = OwnedHandle::from_raw_handle(raw);
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            &info as *const _ as _,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
        {
            return Err("Cannot manage connector process".into());
        }
        Ok(handle)
    }
}

const UPDATE_CLI: &str = "Update Pancake CLI and reconnect.";

fn disconnected_state(state: &mut ProcessState, status: &str, message: &str) -> Value {
    let generation = state
        .state
        .as_ref()
        .and_then(|value| value["generation"].as_u64())
        .unwrap_or(0)
        + 1;
    let value = json!({ "version": 1, "type": "state", "generation": generation, "status": status, "context": null, "message": message });
    state.state = Some(value.clone());
    state.ready = false;
    state.input = None;
    state.offer = None;
    state.persisting = None;
    value
}

fn connect(app: &tauri::AppHandle, directory: PathBuf) {
    if let Err(error) = start_connector(app, directory.clone()) {
        let connector = app.state::<Connector>();
        let mut state = connector.process.lock().unwrap();
        let missing = error
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| error.kind() == std::io::ErrorKind::NotFound);
        let (status, message) = if missing {
            (
                "cli_missing",
                "Install Pancake CLI and Node.js, then reconnect.",
            )
        } else {
            (
                "recovering",
                "Could not start Pancake CLI. Check the installation and reconnect.",
            )
        };
        state.directory = directory;
        state.operation = None;
        let value = disconnected_state(&mut state, status, message);
        drop(state);
        let _ = app.emit("pet-message", value);
        refresh_menu(app);
    }
}

fn start_connector(
    app: &tauri::AppHandle,
    directory: PathBuf,
) -> Result<(), Box<dyn std::error::Error>> {
    let directory_text = directory.to_str().ok_or("Invalid CLI configuration path")?;
    let home = app.path().home_dir()?;
    let watcher = app.path().resource_dir()?.join("watcher/index.mjs");
    let mut command = cli_command::command(&home, &watcher)?;
    command
        .current_dir(home)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn()?;
    #[cfg(windows)]
    {
        match contain_child(&child) {
            Ok(job) => *app.state::<Connector>().job.lock().unwrap() = Some(job),
            Err(error) => {
                let _ = child.kill();
                return Err(error.into());
            }
        }
    }
    let output = child.stdout.take().ok_or("Missing connector output")?;
    let (epoch, base) = {
        let connector = app.state::<Connector>();
        let mut state = connector.process.lock().unwrap();
        state.epoch += 1;
        let base = state
            .state
            .as_ref()
            .and_then(|v| v["generation"].as_u64())
            .unwrap_or(0)
            + 1;
        state.input = child.stdin.take();
        state.operation = None;
        state.ready = false;
        state.presentation = None;
        state.offer = None;
        state.persisting = None;
        state.child = Some(child);
        state.directory = directory.clone();
        (state.epoch, base)
    };
    // The watcher confirms its protocol version on stdout.
    let _ = app
        .state::<Connector>()
        .send("configure", Some(directory_text));
    let (ready, wait_for_ready) = mpsc::channel();
    let watchdog = app.clone();
    std::thread::spawn(move || {
        if wait_for_ready.recv_timeout(Duration::from_secs(5))
            != Err(mpsc::RecvTimeoutError::Timeout)
        {
            return;
        }
        let connector = watchdog.state::<Connector>();
        let mut state = connector.process.lock().unwrap();
        if state.epoch != epoch || state.ready || connector.stopping.load(Ordering::SeqCst) {
            return;
        }
        state.epoch += 1;
        let value = disconnected_state(&mut state, "cli_incompatible", UPDATE_CLI);
        if let Some(child) = state.child.as_mut() {
            let _ = child.kill();
        }
        drop(state);
        let _ = watchdog.emit("pet-message", value);
        refresh_menu(&watchdog);
    });
    let app = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines() {
            let Ok(line) = line else { break };
            if line.len() > 65536 {
                break;
            }
            let Ok(mut value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if matches!(value["type"].as_str(), Some("ready" | "state")) && value["version"] != 1 {
                break;
            }
            if value["version"] != 1
                || !matches!(
                    value["type"].as_str(),
                    Some("ready" | "state" | "celebrate" | "operation" | "presentation_saved")
                )
            {
                continue;
            }
            let connector = app.state::<Connector>();
            if connector.stopping.load(Ordering::SeqCst) {
                break;
            }
            let Ok(mut state) = connector.process.lock() else {
                break;
            };
            if state.epoch != epoch {
                break;
            }
            if value["type"] == "ready" {
                state.ready = true;
                let _ = ready.send(());
                continue;
            }
            if !state.ready {
                break;
            }
            if value["type"] == "presentation_saved" {
                if state
                    .persisting
                    .as_deref()
                    .is_some_and(|id| value["deliveryId"] == id)
                {
                    state.persisting = None;
                    connector.persistence_finished.notify_all();
                }
                continue;
            }
            if value["type"] == "operation" {
                if value["operation"] != "environment"
                    || value["directory"].as_str() != state.directory.to_str()
                {
                    continue;
                }
                value.as_object_mut().unwrap().remove("directory");
                state.operation = Some(value.clone());
                drop(state);
                let _ = app.emit("pet-operation", value);
                refresh_menu(&app);
                continue;
            }
            let Some(generation) = value["generation"].as_u64() else {
                continue;
            };
            let Some(generation) = generation.checked_add(base) else {
                continue;
            };
            value["generation"] = json!(generation);
            if generation
                < state
                    .state
                    .as_ref()
                    .and_then(|s| s["generation"].as_u64())
                    .unwrap_or(0)
            {
                continue;
            }
            let menu_changed = value["type"] == "state"
                && state.state.as_ref().map(|s| &s["context"]["environment"])
                    != Some(&value["context"]["environment"]);
            if value["type"] == "state" {
                if state
                    .offer
                    .as_ref()
                    .is_some_and(|offer| offer.generation < generation)
                {
                    state.offer = None;
                }
                state.state = Some(value.clone());
            } else {
                let (Some(id), Some(expires_at)) =
                    (value["deliveryId"].as_str(), value["expiresAt"].as_u64())
                else {
                    continue;
                };
                state.offer = Some(CelebrationOffer {
                    id: id.to_owned(),
                    generation,
                    expires_at,
                    awaiting_visual: false,
                });
            }
            drop(state);
            let _ = app.emit("pet-message", value);
            if menu_changed {
                refresh_menu(&app);
            }
        }
        if !app.state::<Connector>().stopping.load(Ordering::SeqCst) {
            let connector = app.state::<Connector>();
            let mut state = connector.process.lock().unwrap();
            if state.epoch != epoch {
                return;
            }
            let (status, message) = if state.ready {
                (
                    "recovering",
                    "The connector stopped. Reconnect to resume checking payments.",
                )
            } else {
                ("cli_incompatible", UPDATE_CLI)
            };
            let value = disconnected_state(&mut state, status, message);
            connector.persistence_finished.notify_all();
            let pending = state.operation.take().filter(|v| v["status"] == "pending");
            drop(state);
            let _ = app.emit("pet-message", value);
            if let Some(mut operation) = pending {
                operation["status"] = json!("error");
                operation["message"] = json!("The connector stopped. Reconnect to continue.");
                let _ = app.emit("pet-operation", operation);
            }
            refresh_menu(&app);
        }
    });
    Ok(())
}

fn on_run_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    match event {
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            let connector = app.state::<Connector>();
            if connector.exit_ready.load(Ordering::SeqCst) {
                return;
            }
            api.prevent_exit();
            if connector.exiting.swap(true, Ordering::SeqCst) {
                return;
            }
            coin_shower::stop(app);
            let app = app.clone();
            std::thread::spawn(move || {
                let connector = app.state::<Connector>();
                connector.wait_for_persistence();
                connector.stop();
                connector.exit_ready.store(true, Ordering::SeqCst);
                app.exit(code.unwrap_or(0));
            });
        }
        tauri::RunEvent::Exit => app.state::<Connector>().stop(),
        _ => {}
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = show_pet_window(&window);
                let _ = window.set_focus();
            }
            refresh_menu(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(coin_shower::CoinShower::default())
        .manage(Connector {
            process: Mutex::new(ProcessState::default()),
            persistence_finished: Condvar::new(),
            exiting: AtomicBool::new(false),
            exit_ready: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
            #[cfg(windows)]
            job: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            reconnect,
            quit,
            export_skin,
            choose_export,
            open_menu,
            play_coin_preview,
            report_presentation,
            present_celebration,
            coin_shower::start_coin_shower,
            coin_shower::stop_coin_shower,
            coin_shower::coin_shower_ready,
            coin_shower::coin_shower_can_present,
            coin_shower::coin_shower_aim,
            size_controls::resize_pet,
            size_controls::size_controls_state,
            size_controls::update_pet_size,
            #[cfg(any(target_os = "macos", windows))]
            pet_pointer::update_pet_hit_regions
        ])
        .on_menu_event(|app, event| menu_action(app, event.id.as_ref()))
        .on_window_event(|window, event| {
            #[cfg(any(target_os = "macos", windows))]
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Focused(true)) {
                if let Some(pet) = window.app_handle().get_webview_window("main") {
                    pet_pointer::refresh_soon(&pet);
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                match window.label() {
                    "main" => {
                        api.prevent_close();
                        let _ = hide_pet(app);
                        refresh_menu(app);
                    }
                    size_controls::WINDOW => {
                        api.prevent_close();
                        let _ = size_controls::hide(app);
                    }
                    _ => {}
                }
            }
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                for label in ["main", size_controls::WINDOW, coin_shower::WINDOW] {
                    if let Some(window) = app.get_webview_window(label) {
                        presentation::join_desktop_spaces(&window)?;
                    }
                }
            }
            let directory = settings::config_directory(&app.path().home_dir()?);
            let legacy = app
                .path()
                .app_config_dir()
                .ok()
                .map(|dir| dir.join("settings.json"));
            let settings = Settings::load(&directory, legacy.as_deref());
            let preferences = settings.values.lock().unwrap().clone();
            app.manage(settings);
            app.manage(size_controls::PetLayout::new(&preferences));
            #[cfg(any(target_os = "macos", windows))]
            app.manage(pet_pointer::PetPointer::default());
            if let Some(window) = app.get_webview_window(size_controls::WINDOW) {
                let _ = window.set_title(size_controls::title(preferences["language"] == "en"));
            }
            let menu = pet_menu(app.handle())?;
            TrayIconBuilder::with_id("pancake")
                .icon(app.default_window_icon().ok_or("Missing icon")?.clone())
                .tooltip("Pancake Pet")
                .menu(&menu)
                .build(app)?;
            presentation::register();
            connect(app.handle(), directory);
            power::register(app.handle().clone());
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(any(target_os = "macos", windows))]
                pet_pointer::watch(&window)?;
                if let Some(monitor) = window.current_monitor()? {
                    let scale = monitor.scale_factor();
                    let size = monitor.size();
                    let origin = monitor.position();
                    let _ = window.set_position(tauri::LogicalPosition::new(
                        origin.x as f64 / scale + size.width as f64 / scale - 370.0,
                        origin.y as f64 / scale + size.height as f64 / scale - 650.0,
                    ));
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Unable to start Pancake Pet")
        .run(on_run_event);
}
