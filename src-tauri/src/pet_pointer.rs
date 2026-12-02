use std::{ffi::c_void, sync::Mutex, time::Duration};
use tauri::{Manager, State, WebviewWindow};

const MAX_REGIONS: usize = 96;
const NEAR_INTERVAL: Duration = Duration::from_millis(8);
const VISIBLE_INTERVAL: Duration = Duration::from_millis(16);
const HIDDEN_INTERVAL: Duration = Duration::from_millis(100);

// Shape, left, top, right and bottom in fractions of the webview viewport.
type HitRegion = (u8, f64, f64, f64, f64);

#[derive(Default)]
pub struct PetPointer(Mutex<Vec<HitRegion>>);

#[tauri::command]
pub fn update_pet_hit_regions(
    window: WebviewWindow,
    state: State<'_, PetPointer>,
    mut regions: Vec<HitRegion>,
) -> Result<(), &'static str> {
    if window.label() != "main" || regions.len() > MAX_REGIONS {
        return Err("Invalid pet hit regions");
    }
    regions.retain(|&(shape, left, top, right, bottom)| {
        shape <= 1
            && 0.0 <= left
            && left < right
            && right <= 1.0
            && 0.0 <= top
            && top < bottom
            && bottom <= 1.0
    });
    *state.0.lock().unwrap() = regions;
    refresh_soon(&window);
    Ok(())
}

fn contains((shape, left, top, right, bottom): HitRegion, x: f64, y: f64) -> bool {
    if !(left..=right).contains(&x) || !(top..=bottom).contains(&y) {
        return false;
    }
    if shape == 0 {
        return true;
    }
    let x = (2.0 * x - left - right) / (right - left);
    let y = (2.0 * y - top - bottom) / (bottom - top);
    x * x + y * y <= 1.0
}

struct PointerSample {
    x: f64,
    y: f64,
    buttons_down: bool,
}

fn passthrough(regions: &[HitRegion], sample: &PointerSample) -> Option<bool> {
    // Leave routing alone until the current click or drag has been released.
    if sample.buttons_down {
        return None;
    }
    Some(
        !regions
            .iter()
            .any(|&region| contains(region, sample.x, sample.y)),
    )
}

extern "C" {
    fn pancake_pet_pointer_sample(
        handle: *mut c_void,
        x: *mut f64,
        y: *mut f64,
        buttons_down: *mut bool,
    ) -> bool;
    fn pancake_set_pet_pointer_passthrough(handle: *mut c_void, enabled: bool) -> bool;
}

#[cfg(target_os = "macos")]
fn native_handle(window: &WebviewWindow) -> tauri::Result<*mut c_void> {
    window.ns_window()
}

#[cfg(windows)]
fn native_handle(window: &WebviewWindow) -> tauri::Result<*mut c_void> {
    window.hwnd().map(|handle| handle.0)
}

fn refresh(window: &WebviewWindow) -> Duration {
    let Some(state) = window.try_state::<PetPointer>() else {
        return HIDDEN_INTERVAL;
    };
    let Ok(handle) = native_handle(window) else {
        return HIDDEN_INTERVAL;
    };
    let mut sample = PointerSample {
        x: 0.0,
        y: 0.0,
        buttons_down: false,
    };
    let visible = unsafe {
        pancake_pet_pointer_sample(
            handle,
            &mut sample.x,
            &mut sample.y,
            &mut sample.buttons_down,
        )
    };
    if !visible {
        unsafe { pancake_set_pet_pointer_passthrough(handle, true) };
        return HIDDEN_INTERVAL;
    }

    let pass = passthrough(&state.0.lock().unwrap(), &sample);
    if let Some(pass) = pass {
        unsafe { pancake_set_pet_pointer_passthrough(handle, pass) };
    }
    // Sample faster near the pet, where crossing an edge can change the recipient of the next click.
    if (-0.25..=1.25).contains(&sample.x) && (-0.25..=1.25).contains(&sample.y) {
        NEAR_INTERVAL
    } else {
        VISIBLE_INTERVAL
    }
}

pub fn refresh_soon(window: &WebviewWindow) {
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        refresh(&target);
    });
}

pub fn watch(window: &WebviewWindow) -> std::io::Result<()> {
    if let Ok(handle) = native_handle(window) {
        unsafe { pancake_set_pet_pointer_passthrough(handle, true) };
    }
    let window = window.clone();
    std::thread::Builder::new()
        .name("pet-pointer".into())
        .spawn(move || loop {
            let target = window.clone();
            let (done, next) = std::sync::mpsc::channel();
            // A native menu or window drag can hold the event loop. Keep just one pending sample.
            if window
                .run_on_main_thread(move || {
                    let _ = done.send(refresh(&target));
                })
                .is_err()
            {
                break;
            }
            let Ok(delay) = next.recv() else { break };
            std::thread::sleep(delay);
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{passthrough, PointerSample};

    #[test]
    fn only_pet_silhouette_and_controls_receive_mouse_input() {
        let regions = [(1, 0.25, 0.25, 0.75, 0.75), (0, 0.4, 0.8, 0.6, 0.9)];
        let hit = |x, y| {
            passthrough(
                &regions,
                &PointerSample {
                    x,
                    y,
                    buttons_down: false,
                },
            )
        };
        assert_eq!(hit(0.5, 0.5), Some(false));
        assert_eq!(hit(0.41, 0.89), Some(false));
        assert_eq!(hit(0.26, 0.26), Some(true));
        assert_eq!(hit(0.2, 0.85), Some(true));
        assert_eq!(hit(-0.2, 0.5), Some(true));
    }

    #[test]
    fn switching_routing_waits_for_button_release() {
        let regions = [(0, 0.25, 0.25, 0.75, 0.75)];
        for (x, y) in [(0.5, 0.5), (0.2, 0.2)] {
            assert_eq!(
                passthrough(
                    &regions,
                    &PointerSample {
                        x,
                        y,
                        buttons_down: true
                    }
                ),
                None
            );
        }
        assert_eq!(
            passthrough(
                &[],
                &PointerSample {
                    x: 0.5,
                    y: 0.5,
                    buttons_down: false
                }
            ),
            Some(true)
        );
    }
}
