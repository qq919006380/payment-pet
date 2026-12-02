use crate::{presentation, settings::Settings, Connector};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

pub const WINDOW: &str = "coin-shower";
const MAX_DURATION_MS: u64 = 5000;
const VISIBILITY_CHECK_MS: u64 = 100;
const CENTER_HALF_WIDTH: f64 = 0.08;

#[derive(Default)]
pub struct CoinShower {
    ready: AtomicBool,
    presentable: AtomicBool,
    playback: Mutex<Playback>,
}

#[derive(Default)]
struct Playback {
    deadline: Option<Instant>,
    watching: bool,
}

#[repr(C)]
#[derive(Default)]
struct ShowerGeometry {
    offset_x: f64,
    offset_y: f64,
    width: f64,
    height: f64,
    pet_width: f64,
}

impl ShowerGeometry {
    fn origin(&self) -> (f64, f64) {
        (
            (self.offset_x / self.width).clamp(0.0, 1.0),
            (self.offset_y / self.height).clamp(0.0, 1.0),
        )
    }

    fn facing(&self) -> i8 {
        let dx = self.width / 2.0 - self.offset_x;
        if dx.abs() <= self.width * CENTER_HALF_WIDTH {
            0
        } else if dx > 0.0 {
            1
        } else {
            -1
        }
    }

    fn aim(&self, grip_offset_x: f64, barrel_length_x: f64) -> ShowerAim {
        let facing = self.facing();
        let dx =
            self.width / 2.0 - self.offset_x - f64::from(facing) * grip_offset_x * self.pet_width;
        let dy = self.height / 2.0 - self.offset_y;
        if dx * f64::from(facing) <= 0.0 || dx.hypot(dy) <= barrel_length_x * self.pet_width {
            return ShowerAim::UPRIGHT;
        }
        ShowerAim {
            angle: dy.atan2(dx),
            facing,
        }
    }
}

struct ShowerAim {
    angle: f64,
    facing: i8,
}

impl ShowerAim {
    const UPRIGHT: Self = Self {
        angle: -std::f64::consts::FRAC_PI_2,
        facing: 0,
    };
}

struct ShowerText {
    symbols: Vec<String>,
    amounts: Vec<String>,
    preview: bool,
}

impl ShowerText {
    fn new(symbols: Vec<String>, amounts: Vec<String>, preview: bool) -> Self {
        Self {
            symbols: bounded_texts(symbols, 32, 8),
            amounts: bounded_texts(amounts, 32, 96),
            preview,
        }
    }

    fn payload(
        mut self,
        geometry: &ShowerGeometry,
        angle: f64,
        duration_ms: u64,
        show_amount: bool,
        language: &str,
    ) -> Value {
        if !show_amount {
            self.amounts.clear();
        }
        let (origin_x, origin_y) = geometry.origin();
        json!({
            "originX": origin_x,
            "originY": origin_y,
            "angle": angle,
            "durationMs": duration_ms,
            "symbols": self.symbols,
            "amounts": self.amounts,
            "preview": self.preview,
            "language": language,
        })
    }
}

fn bounded_text(text: &str, length: usize) -> String {
    text.chars()
        .filter(|character| !character.is_control() && !matches!(character, '<' | '>' | '&'))
        .take(length)
        .collect()
}

fn bounded_texts(texts: Vec<String>, count: usize, length: usize) -> Vec<String> {
    texts
        .into_iter()
        .take(count)
        .map(|text| bounded_text(&text, length))
        .filter(|text| !text.is_empty())
        .collect()
}

#[tauri::command]
pub fn coin_shower_ready(window: WebviewWindow) -> bool {
    if window.label() != WINDOW {
        return false;
    }
    window
        .state::<CoinShower>()
        .ready
        .store(true, Ordering::Release);
    true
}

#[tauri::command]
pub async fn coin_shower_aim(
    window: WebviewWindow,
    anchor_x: f64,
    anchor_y: f64,
    grip_offset_x: f64,
    barrel_length_x: f64,
) -> Option<Value> {
    if window.label() != "main"
        || !anchor_x.is_finite()
        || !anchor_y.is_finite()
        || !(0.0..=0.5).contains(&grip_offset_x)
        || !(0.0..=0.5).contains(&barrel_length_x)
        || barrel_length_x == 0.0
    {
        return None;
    }
    let pet = window.clone();
    let (respond, mut result) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let anchor = (anchor_x.clamp(0.0, 1.0), anchor_y.clamp(0.0, 1.0));
            let aim = shower_geometry(&pet, None, anchor)
                .map(|geometry| geometry.aim(grip_offset_x, barrel_length_x));
            let _ = respond.try_send(aim);
        })
        .ok()?;
    result
        .recv()
        .await
        .flatten()
        .map(|aim| json!({ "angle": aim.angle, "facing": aim.facing }))
}

#[tauri::command]
pub async fn coin_shower_can_present(
    window: WebviewWindow,
    generation: Option<u64>,
    expires_at: Option<u64>,
) -> bool {
    if window.label() != "main" || generation.is_some() != expires_at.is_some() {
        return false;
    }
    let pet = window.clone();
    let (respond, mut result) = tauri::async_runtime::channel(1);
    if window
        .run_on_main_thread(move || {
            let _ = respond.try_send(can_show(&pet, generation.zip(expires_at)));
        })
        .is_err()
    {
        return false;
    }
    result.recv().await.unwrap_or(false)
}

#[tauri::command]
#[allow(
    clippy::too_many_arguments,
    reason = "Tauri receives named IPC arguments"
)]
pub async fn start_coin_shower(
    window: WebviewWindow,
    anchor_x: f64,
    anchor_y: f64,
    angle: f64,
    duration_ms: u64,
    generation: Option<u64>,
    expires_at: Option<u64>,
    symbols: Vec<String>,
    amounts: Vec<String>,
    preview: bool,
) -> &'static str {
    if window.label() != "main"
        || !anchor_x.is_finite()
        || !anchor_y.is_finite()
        || !angle.is_finite()
        || generation.is_some() != expires_at.is_some()
    {
        return "blocked";
    }
    let app = window.app_handle().clone();
    let text = ShowerText::new(symbols, amounts, preview);
    let (respond, mut result) = tauri::async_runtime::channel(1);
    if window
        .run_on_main_thread(move || {
            let duration = duration_ms.clamp(1, MAX_DURATION_MS);
            let anchor = (anchor_x.clamp(0.0, 1.0), anchor_y.clamp(0.0, 1.0));
            let shown = show(
                &app,
                anchor,
                angle,
                duration,
                generation.zip(expires_at),
                text,
            );
            let _ = respond.try_send(shown);
        })
        .is_err()
    {
        return "blocked";
    }
    result.recv().await.unwrap_or("blocked")
}

#[tauri::command]
pub fn stop_coin_shower(window: WebviewWindow) {
    if window.label() == "main" {
        let app = window.app_handle().clone();
        let _ = window.run_on_main_thread(move || stop(&app));
    }
}

pub fn hide_amounts(app: &AppHandle) {
    let _ = app.emit_to(WINDOW, "coin-shower-hide-amounts", ());
}

pub fn native_visible(pet: &WebviewWindow) -> bool {
    !pet.state::<Connector>().exiting.load(Ordering::SeqCst)
        && !crate::power::sleeping()
        && presentation::visible(pet)
}

pub fn update_presentation(app: &AppHandle, visible: bool) {
    let interrupted = !visible && stop_playback(app);
    let state = app.state::<CoinShower>();
    if state.presentable.swap(visible, Ordering::AcqRel) != visible || interrupted {
        let _ = app.emit_to("main", "pet-presentation-setting", visible);
    }
    if let Ok(mut process) = app.state::<Connector>().process.lock() {
        let _ = process.update_presentation(visible);
    }
}

pub fn stop(app: &AppHandle) {
    stop_playback(app);
}

fn stop_playback(app: &AppHandle) -> bool {
    let state = app.state::<CoinShower>();
    let stopped = state.playback.lock().unwrap().deadline.take().is_some();
    if stopped {
        hide(app);
    }
    stopped
}

fn hide(app: &AppHandle) {
    if let Some(overlay) = app.get_webview_window(WINDOW) {
        hide_overlay(&overlay);
        let _ = overlay.emit_to(WINDOW, "coin-shower-stop", ());
    }
}

fn can_show(pet: &WebviewWindow, payment: Option<(u64, u64)>) -> bool {
    if !native_visible(pet) {
        update_presentation(pet.app_handle(), false);
        return false;
    }
    let connector = pet.state::<Connector>();
    payment.is_none_or(|(generation, expires_at)| {
        let current = connector
            .process
            .lock()
            .ok()
            .and_then(|process| process.state.as_ref()?.get("generation")?.as_u64());
        current == Some(generation)
            && SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .is_ok_and(|now| now.as_millis() <= u128::from(expires_at))
    })
}

fn show(
    app: &AppHandle,
    anchor: (f64, f64),
    angle: f64,
    duration_ms: u64,
    payment: Option<(u64, u64)>,
    text: ShowerText,
) -> &'static str {
    let Some(pet) = app.get_webview_window("main") else {
        return "blocked";
    };
    if !can_show(&pet, payment) {
        return "blocked";
    }
    let state = app.state::<CoinShower>();
    if !state.ready.load(Ordering::Acquire) {
        return fallback(app, duration_ms);
    }
    let Some(overlay) = app.get_webview_window(WINDOW) else {
        return fallback(app, duration_ms);
    };
    let Some(geometry) = shower_geometry(&pet, Some(&overlay), anchor) else {
        return fallback(app, duration_ms);
    };
    if !can_show(&pet, payment) {
        return "blocked";
    }
    if !show_overlay(&pet, &overlay) {
        return fallback(app, duration_ms);
    }
    if !can_show(&pet, payment) {
        hide(app);
        return "blocked";
    }
    let settings = app.state::<Settings>();
    let (show_amount, language) = settings.values.lock().map_or((false, "zh"), |values| {
        (
            values["showAmount"].as_bool().unwrap_or(true),
            if values["language"] == "en" {
                "en"
            } else {
                "zh"
            },
        )
    });
    let payload = text.payload(&geometry, angle, duration_ms, show_amount, language);
    if overlay
        .emit_to(WINDOW, "coin-shower-effect", payload)
        .is_err()
    {
        hide(app);
        return fallback(app, duration_ms);
    }
    track_playback(app, duration_ms);
    "started"
}

fn fallback(app: &AppHandle, duration_ms: u64) -> &'static str {
    stop(app);
    track_playback(app, duration_ms);
    "unavailable"
}

fn track_playback(app: &AppHandle, duration_ms: u64) {
    let state = app.state::<CoinShower>();
    let mut playback = state.playback.lock().unwrap();
    playback.deadline =
        Some(Instant::now() + Duration::from_millis(duration_ms + VISIBILITY_CHECK_MS));
    if !playback.watching {
        playback.watching = true;
        watch_playback(app.clone());
    }
}

#[cfg(target_os = "macos")]
fn show_overlay(_pet: &WebviewWindow, overlay: &WebviewWindow) -> bool {
    use std::ffi::c_void;

    extern "C" {
        fn pancake_show_coin_shower(overlay: *mut c_void);
    }

    overlay
        .ns_window()
        .map(|handle| unsafe { pancake_show_coin_shower(handle) })
        .is_ok()
}

#[cfg(windows)]
fn show_overlay(pet: &WebviewWindow, overlay: &WebviewWindow) -> bool {
    use std::ffi::c_void;

    extern "C" {
        fn pancake_show_coin_shower(pet: *mut c_void, overlay: *mut c_void) -> bool;
    }

    let (Ok(pet), Ok(window)) = (pet.hwnd(), overlay.hwnd()) else {
        return false;
    };
    overlay.set_ignore_cursor_events(true).is_ok()
        && unsafe { pancake_show_coin_shower(pet.0, window.0) }
}

#[cfg(windows)]
fn hide_overlay(overlay: &WebviewWindow) {
    use std::ffi::c_void;

    extern "C" {
        fn pancake_hide_coin_shower(overlay: *mut c_void);
    }

    if let Ok(window) = overlay.hwnd() {
        unsafe { pancake_hide_coin_shower(window.0) };
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn show_overlay(_pet: &WebviewWindow, overlay: &WebviewWindow) -> bool {
    overlay.set_ignore_cursor_events(true).is_ok() && overlay.show().is_ok()
}

#[cfg(not(windows))]
fn hide_overlay(overlay: &WebviewWindow) {
    let _ = overlay.hide();
}

fn watch_playback(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(VISIBILITY_CHECK_MS));
        let target = app.clone();
        let (respond, result) = std::sync::mpsc::sync_channel(1);
        if app
            .run_on_main_thread(move || {
                let state = target.state::<CoinShower>();
                let deadline = state.playback.lock().unwrap().deadline;
                if let Some(deadline) = deadline {
                    let visible = target
                        .get_webview_window("main")
                        .is_some_and(|pet| native_visible(&pet));
                    if !visible {
                        update_presentation(&target, false);
                    } else if Instant::now() >= deadline {
                        stop(&target);
                    }
                }
                let mut playback = state.playback.lock().unwrap();
                let watching = playback.deadline.is_some();
                playback.watching = watching;
                let _ = respond.send(watching);
            })
            .is_err()
            || result.recv() != Ok(true)
        {
            break;
        }
    });
}

#[cfg(target_os = "macos")]
fn shower_geometry(
    pet: &WebviewWindow,
    overlay: Option<&WebviewWindow>,
    anchor: (f64, f64),
) -> Option<ShowerGeometry> {
    use std::ffi::c_void;

    extern "C" {
        fn pancake_coin_shower_geometry(
            pet: *mut c_void,
            overlay: *mut c_void,
            anchor_x: f64,
            anchor_y: f64,
            geometry: &mut ShowerGeometry,
        ) -> bool;
    }

    let pet_handle = pet.ns_window().ok()?;
    let overlay_handle = match overlay {
        Some(overlay) => overlay.ns_window().ok()?,
        None => std::ptr::null_mut(),
    };
    let mut geometry = ShowerGeometry::default();
    unsafe {
        pancake_coin_shower_geometry(
            pet_handle,
            overlay_handle,
            anchor.0,
            anchor.1,
            &mut geometry,
        )
    }
    .then_some(geometry)
}

#[cfg(not(target_os = "macos"))]
fn shower_geometry(
    pet: &WebviewWindow,
    overlay: Option<&WebviewWindow>,
    anchor: (f64, f64),
) -> Option<ShowerGeometry> {
    let pet_pos = pet.inner_position().ok()?;
    let pet_size = pet.inner_size().ok()?;
    let x = f64::from(pet_pos.x) + f64::from(pet_size.width) * anchor.0;
    let y = f64::from(pet_pos.y) + f64::from(pet_size.height) * anchor.1;
    // Monitor bounds are physical pixels, with half-open edges even for negative origins.
    let monitor = pet
        .monitor_from_point(x.floor(), y.floor())
        .ok()
        .flatten()
        .or_else(|| pet.current_monitor().ok().flatten())?;
    let origin = monitor.position();
    let bounds = monitor.size();
    if bounds.width == 0 || bounds.height == 0 {
        return None;
    }
    if let Some(overlay) = overlay {
        overlay.set_position(*origin).ok()?;
        overlay.set_size(*bounds).ok()?;
    }
    Some(ShowerGeometry {
        offset_x: x - f64::from(origin.x),
        offset_y: y - f64::from(origin.y),
        width: f64::from(bounds.width),
        height: f64::from(bounds.height),
        pet_width: f64::from(pet_size.width),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_side_grip_aims_toward_the_monitor_center_in_screen_coordinates() {
        let geometry = ShowerGeometry {
            offset_x: 120.0,
            offset_y: 25.0,
            width: 160.0,
            height: 100.0,
            pet_width: 40.0,
        };
        assert_eq!(geometry.origin(), (0.75, 0.25));
        let aim = geometry.aim(0.125, 0.125);
        assert_eq!(aim.facing, -1);
        assert_eq!(aim.angle, 25.0_f64.atan2(-35.0));
        let left = ShowerGeometry {
            offset_x: 40.0,
            ..geometry
        };
        let aim = left.aim(0.125, 0.125);
        assert_eq!(aim.facing, 1);
        assert_eq!(aim.angle, 25.0_f64.atan2(35.0));
    }

    #[test]
    fn the_horizontal_middle_and_a_grip_past_center_aim_upright() {
        let centered = ShowerGeometry {
            offset_x: 88.0,
            offset_y: 98.0,
            width: 160.0,
            height: 100.0,
            pet_width: 100.0,
        };
        let aim = centered.aim(0.125, 0.125);
        assert_eq!(aim.facing, 0);
        assert_eq!(aim.angle, -std::f64::consts::FRAC_PI_2);
        let grip_past_center = ShowerGeometry {
            offset_x: 66.0,
            ..centered
        };
        assert_eq!(grip_past_center.aim(0.2, 0.125).facing, 0);
    }

    #[test]
    fn a_scaled_barrel_that_reaches_center_aims_upright_on_either_side() {
        let screen_left = -1200.0;
        let geometry = ShowerGeometry {
            offset_x: -670.0 - screen_left,
            offset_y: 400.0,
            width: 1280.0,
            height: 800.0,
            pet_width: 544.0,
        };
        let grip_offset_x = 81.6 / geometry.pet_width;
        let barrel_length_x = 84.0 / geometry.pet_width;
        assert_eq!(geometry.aim(grip_offset_x, barrel_length_x).facing, 0);
        let right = ShowerGeometry {
            offset_x: 750.0,
            ..geometry
        };
        assert_eq!(right.aim(grip_offset_x, barrel_length_x).facing, 0);
        let enough_room = ShowerGeometry {
            offset_x: 460.0,
            ..geometry
        };
        assert_eq!(enough_room.aim(grip_offset_x, barrel_length_x).facing, 1);

        let exact = ShowerGeometry {
            offset_x: 504.0,
            pet_width: 512.0,
            ..geometry
        };
        assert_eq!(exact.aim(0.125, 0.140625).facing, 0);
        let doubled = ShowerGeometry {
            offset_x: enough_room.offset_x * 2.0,
            offset_y: enough_room.offset_y * 2.0,
            width: enough_room.width * 2.0,
            height: enough_room.height * 2.0,
            pet_width: enough_room.pet_width * 2.0,
        };
        let aim = doubled.aim(grip_offset_x, barrel_length_x);
        assert_eq!(aim.facing, 1);
        assert_eq!(
            aim.angle,
            enough_room.aim(grip_offset_x, barrel_length_x).angle
        );
    }

    #[test]
    fn bounds_currency_and_amount_text() {
        let text = ShowerText::new(
            vec!["<NT$>\n123456789".into(); 40],
            vec!["+ $0.00".into(); 40],
            false,
        );
        assert_eq!(text.symbols, vec!["NT$12345"; 32]);
        assert_eq!(text.amounts, vec!["+ $0.00"; 32]);
        assert!(!text.preview);
    }

    #[test]
    fn hiding_amounts_preserves_currency_symbols() {
        let text = ShowerText::new(vec!["$".into()], vec!["+ $0.00".into()], false);
        let geometry = ShowerGeometry {
            offset_x: 80.0,
            offset_y: 50.0,
            width: 160.0,
            height: 100.0,
            pet_width: 40.0,
        };
        assert_eq!(
            text.payload(&geometry, -1.5, 4200, false, "zh"),
            json!({
                "originX": 0.5,
                "originY": 0.5,
                "angle": -1.5,
                "durationMs": 4200,
                "symbols": ["$"],
                "amounts": [],
                "preview": false,
                "language": "zh",
            })
        );
    }
}
