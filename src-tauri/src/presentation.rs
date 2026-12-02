use std::ffi::c_void;
use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
extern "C" {
    fn pancake_join_desktop_spaces(window: *mut c_void);
    fn pancake_watch_presentation();
    fn pancake_can_present(window: *mut c_void) -> bool;
}

#[cfg(windows)]
extern "C" {
    fn pancake_can_present(window: *mut c_void) -> bool;
}

#[cfg(target_os = "macos")]
pub fn join_desktop_spaces(window: &WebviewWindow) -> tauri::Result<()> {
    let handle = window.ns_window()?;
    unsafe { pancake_join_desktop_spaces(handle) };
    Ok(())
}

pub fn register() {
    #[cfg(target_os = "macos")]
    unsafe {
        pancake_watch_presentation();
    }
}

pub fn visible(window: &WebviewWindow) -> bool {
    if window.label() != "main" {
        return false;
    }
    #[cfg(target_os = "macos")]
    {
        window
            .ns_window()
            .is_ok_and(|handle| unsafe { pancake_can_present(handle) })
    }
    #[cfg(windows)]
    {
        window
            .hwnd()
            .is_ok_and(|handle| unsafe { pancake_can_present(handle.0) })
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        false
    }
}
