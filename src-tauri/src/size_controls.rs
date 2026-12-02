use crate::settings::Settings;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, State,
    WebviewWindow,
};

pub const WINDOW: &str = "pet-size";
const SIZE_RANGE: std::ops::RangeInclusive<u16> = 50..=160;
const PET_BASE_WIDTH: f64 = 340.0;
// Leaves a gap between the control strip and the visible sprite in the padded pet window.
const STRIP_BOTTOM_AT_STANDARD_SIZE: f64 = 56.0;

pub struct PetLayout(Mutex<Layout>);

struct Layout {
    percent: u16,
    details_open: bool,
    anchor: Option<SizeAnchor>,
}

struct SizeAnchor {
    strip: PhysicalRect<i32, u32>,
    work: PhysicalRect<i32, u32>,
    density: f64,
}

impl PetLayout {
    pub fn new(settings: &Value) -> Self {
        Self(Mutex::new(Layout {
            percent: selected_size(settings),
            details_open: false,
            anchor: None,
        }))
    }
}

fn selected_size(settings: &Value) -> u16 {
    settings["petSizePercent"]
        .as_u64()
        .and_then(|percent| u16::try_from(percent).ok())
        .filter(|percent| SIZE_RANGE.contains(percent))
        .unwrap_or_else(|| match settings["petSize"].as_str() {
            Some("size-small") => 80,
            Some("size-large") => 125,
            _ => 100,
        })
}

pub fn title(in_english: bool) -> &'static str {
    if in_english {
        "Adjust size"
    } else {
        "大小调整"
    }
}

fn pet_size(percent: u16, details_open: bool) -> LogicalSize<f64> {
    let scale = f64::from(percent) / 100.0;
    let height = if details_open {
        288.0 * scale + 272.0
    } else {
        320.0 * scale
    };
    LogicalSize::new((PET_BASE_WIDTH * scale).round(), height.round())
}

fn strip_offset(pet_width: u32) -> i32 {
    (f64::from(pet_width) / PET_BASE_WIDTH * STRIP_BOTTOM_AT_STANDARD_SIZE).round() as i32
}

fn strip_position(
    pet: PhysicalPosition<i32>,
    pet_width: u32,
    max_pet: PhysicalSize<u32>,
    strip: PhysicalSize<u32>,
    work: &PhysicalRect<i32, u32>,
) -> PhysicalPosition<i32> {
    let x = pet.x + (pet_width as i32 - strip.width as i32) / 2;
    let y = pet.y + strip_offset(pet_width) - strip.height as i32;
    let shared_width = max_pet.width.max(strip.width).min(work.size.width);
    let margin = shared_width.saturating_sub(strip.width) as i32 / 2;
    let left = work.position.x + margin;
    let right = left + work.size.width.saturating_sub(shared_width) as i32;
    let height_below = max_pet
        .height
        .saturating_sub(strip_offset(max_pet.width) as u32);
    let reserved_height = strip.height.saturating_add(height_below);
    let bottom = work.position.y + work.size.height.saturating_sub(reserved_height) as i32;
    PhysicalPosition::new(x.clamp(left, right), y.clamp(work.position.y, bottom))
}

fn pet_position(
    position: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    work: &PhysicalRect<i32, u32>,
    strip: Option<&PhysicalRect<i32, u32>>,
) -> PhysicalPosition<i32> {
    let target = strip.map_or(position, |strip| {
        PhysicalPosition::new(
            strip.position.x + (strip.size.width as i32 - size.width as i32) / 2,
            strip.position.y + strip.size.height as i32 - strip_offset(size.width),
        )
    });
    PhysicalPosition::new(
        target.x.clamp(
            work.position.x,
            work.position.x + work.size.width.saturating_sub(size.width) as i32,
        ),
        target.y.clamp(
            work.position.y,
            work.position.y + work.size.height.saturating_sub(size.height) as i32,
        ),
    )
}

fn set_position(
    window: &WebviewWindow,
    position: PhysicalPosition<i32>,
    destination_density: f64,
) -> tauri::Result<()> {
    // AppKit positions windows in points, even when the window is still on another screen.
    if cfg!(target_os = "macos") {
        window.set_position(position.to_logical::<f64>(destination_density))
    } else {
        window.set_position(position)
    }
}

pub fn show(app: &AppHandle) -> Result<(), String> {
    let pet = app
        .get_webview_window("main")
        .ok_or("Pet window unavailable")?;
    let controls = app
        .get_webview_window(WINDOW)
        .ok_or("Size controls unavailable")?;
    crate::show_pet_window(&pet).map_err(|_| "Cannot show pet")?;
    if !controls.is_visible().unwrap_or(false) {
        let monitor = pet
            .current_monitor()
            .map_err(|_| "Monitor unavailable")?
            .ok_or("Monitor unavailable")?;
        let density = monitor.scale_factor();
        let work = *monitor.work_area();
        let position = pet
            .outer_position()
            .map_err(|_| "Pet position unavailable")?;
        let strip = controls
            .inner_size()
            .map_err(|_| "Size controls unavailable")?
            .to_logical::<f64>(
                controls
                    .scale_factor()
                    .map_err(|_| "Size controls unavailable")?,
            )
            .to_physical(density);
        let state = app.state::<PetLayout>();
        let mut layout = state.0.lock().map_err(|_| "Pet layout unavailable")?;
        let current = pet_size(layout.percent, layout.details_open).to_physical(density);
        let max = pet_size(*SIZE_RANGE.end(), layout.details_open).to_physical(density);
        let strip = PhysicalRect {
            position: strip_position(position, current.width, max, strip, &work),
            size: strip,
        };
        set_position(&controls, strip.position, density)
            .map_err(|_| "Cannot position size controls")?;
        let anchor = SizeAnchor {
            strip,
            work,
            density,
        };
        apply_layout(app, layout.percent, layout.details_open, Some(&anchor))?;
        controls.show().map_err(|_| "Cannot show size controls")?;
        layout.anchor = Some(anchor);
    }
    controls
        .set_focus()
        .map_err(|_| "Cannot focus size controls".into())
}

fn apply_layout(
    app: &AppHandle,
    percent: u16,
    details_open: bool,
    anchor: Option<&SizeAnchor>,
) -> Result<(), String> {
    let pet = app
        .get_webview_window("main")
        .ok_or("Pet window unavailable")?;
    let position = pet.outer_position().map_err(|_| "Pet window unavailable")?;
    let (density, work, strip) = if let Some(anchor) = anchor {
        (anchor.density, Some(anchor.work), Some(&anchor.strip))
    } else {
        let monitor = pet.current_monitor().map_err(|_| "Monitor unavailable")?;
        (
            pet.scale_factor().map_err(|_| "Pet window unavailable")?,
            monitor.map(|monitor| *monitor.work_area()),
            None,
        )
    };
    let mut size = pet_size(percent, details_open).to_physical::<u32>(density);
    let target = work.map(|work| {
        size.height = size.height.min(work.size.height);
        pet_position(position, size, &work, strip)
    });
    if cfg!(target_os = "macos") {
        pet.set_size(size.to_logical::<f64>(density))
    } else {
        pet.set_size(size)
    }
    .map_err(|_| "Cannot resize pet")?;
    if let Some(target) = target.filter(|target| *target != position) {
        set_position(&pet, target, density).map_err(|_| "Cannot position pet")?;
    }
    app.emit_to("main", "pet-size-setting", percent)
        .map_err(|_| "Cannot update pet size".into())
}

fn save_size(app: &AppHandle, percent: u16) -> Result<(), String> {
    let saved = {
        let settings = app.state::<Settings>();
        let settings = settings.values.lock().map_err(|_| "Settings unavailable")?;
        selected_size(&settings)
    };
    if saved != percent {
        app.state::<Settings>()
            .save("petSizePercent", json!(percent))?;
    }
    Ok(())
}

pub fn hide(app: &AppHandle) -> Result<(), String> {
    let layout = app.state::<PetLayout>();
    let mut layout = layout.0.lock().map_err(|_| "Pet layout unavailable")?;
    layout.anchor = None;
    let percent = layout.percent;
    drop(layout);
    if let Some(controls) = app.get_webview_window(WINDOW) {
        controls.hide().map_err(|_| "Cannot hide size controls")?;
    }
    save_size(app, percent)
}

#[tauri::command]
pub fn resize_pet(
    window: WebviewWindow,
    layout: State<PetLayout>,
    details_open: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Pet window required".into());
    }
    let mut layout = layout.0.lock().map_err(|_| "Pet layout unavailable")?;
    apply_layout(
        window.app_handle(),
        layout.percent,
        details_open,
        layout.anchor.as_ref(),
    )?;
    layout.details_open = details_open;
    Ok(())
}

#[tauri::command]
pub fn size_controls_state(
    window: WebviewWindow,
    layout: State<PetLayout>,
    settings: State<Settings>,
) -> Result<Value, String> {
    if window.label() != WINDOW {
        return Err("Size controls required".into());
    }
    let percent = layout
        .0
        .lock()
        .map_err(|_| "Pet layout unavailable")?
        .percent;
    let settings = settings.values.lock().map_err(|_| "Settings unavailable")?;
    let language = if settings["language"] == "en" {
        "en"
    } else {
        "zh"
    };
    Ok(
        json!({ "percent": percent, "language": language, "min": SIZE_RANGE.start(), "max": SIZE_RANGE.end() }),
    )
}

#[tauri::command]
pub fn update_pet_size(
    window: WebviewWindow,
    layout: State<PetLayout>,
    percent: u16,
    save: bool,
) -> Result<(), String> {
    if window.label() != WINDOW || !SIZE_RANGE.contains(&percent) {
        return Err("Invalid pet size request".into());
    }
    let mut layout = layout.0.lock().map_err(|_| "Pet layout unavailable")?;
    if layout.percent != percent {
        apply_layout(
            window.app_handle(),
            percent,
            layout.details_open,
            layout.anchor.as_ref(),
        )?;
        layout.percent = percent;
    }
    if save {
        save_size(window.app_handle(), percent)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{pet_position, pet_size, selected_size, strip_offset, strip_position};
    use serde_json::json;
    use tauri::{PhysicalPosition, PhysicalRect, PhysicalSize};

    #[test]
    fn strip_centers_above_pet_and_stays_inside_the_current_monitor() {
        let work = PhysicalRect {
            position: PhysicalPosition::new(-2000, 48),
            size: PhysicalSize::new(2000, 1200),
        };
        let strip = PhysicalSize::new(512, 80);
        let max = pet_size(160, false).to_physical(2.0);
        assert_eq!(
            strip_position(PhysicalPosition::new(-1000, 200), 680, max, strip, &work),
            PhysicalPosition::new(-916, 232)
        );
        assert_eq!(
            strip_position(PhysicalPosition::new(-180, 48), 340, max, strip, &work),
            PhysicalPosition::new(-800, 48)
        );
    }

    #[test]
    fn strip_reserves_room_and_stays_above_all_sizes_at_bottom_right() {
        let work = PhysicalRect {
            position: PhysicalPosition::new(0, 24),
            size: PhysicalSize::new(1440, 860),
        };
        let initial = PhysicalPosition::new(1100, 564);
        let strip_size = PhysicalSize::new(256, 40);
        let max = pet_size(160, false).to_physical(1.0);
        let strip = PhysicalRect {
            position: strip_position(initial, 340, max, strip_size, &work),
            size: strip_size,
        };
        for percent in [50, 100, 160] {
            let size = pet_size(percent, false).to_physical(1.0);
            let position = pet_position(initial, size, &work, Some(&strip));
            assert_eq!(position.x + size.width as i32 / 2, strip.position.x + 128);
            assert_eq!(position.y + strip_offset(size.width), strip.position.y + 40);
            assert!(position.x + size.width as i32 <= 1440);
            assert!(position.y + size.height as i32 <= 884);
        }
    }

    #[test]
    fn saved_sizes_support_custom_values_and_legacy_settings() {
        assert_eq!(selected_size(&json!({})), 100);
        assert_eq!(selected_size(&json!({ "petSize": "size-small" })), 80);
        assert_eq!(selected_size(&json!({ "petSize": "size-large" })), 125);
        for percent in [50, 137, 160] {
            assert_eq!(
                selected_size(&json!({ "petSizePercent": percent, "petSize": "size-small" })),
                percent
            );
        }
        for invalid in [
            json!(49),
            json!(161),
            json!(65586),
            json!(-1),
            json!("137"),
            json!(137.5),
        ] {
            assert_eq!(selected_size(&json!({ "petSizePercent": invalid })), 100);
        }
    }
}
