use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::Manager;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static SLEEPING: AtomicBool = AtomicBool::new(false);

pub fn sleeping() -> bool {
    SLEEPING.load(Ordering::Acquire)
}

pub fn notify(sleeping: bool) {
    SLEEPING.store(sleeping, Ordering::Release);
    if let Some(app) = APP.get() {
        if sleeping {
            let target = app.clone();
            let _ = app.run_on_main_thread(move || {
                crate::coin_shower::update_presentation(&target, false)
            });
        }
        let _ = app
            .state::<crate::Connector>()
            .send(if sleeping { "sleep" } else { "wake" }, None);
    }
}

pub fn register(app: tauri::AppHandle) {
    let _ = APP.set(app);
    #[cfg(target_os = "macos")]
    unsafe {
        pancake_watch_power(mac_callback);
    }
    #[cfg(windows)]
    unsafe {
        static PARAMS: Parameters = Parameters {
            callback: win_callback,
            context: std::ptr::null_mut(),
        };
        let mut handle = std::ptr::null_mut();
        PowerRegisterSuspendResumeNotification(2, &PARAMS, &mut handle);
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn pancake_watch_power(callback: extern "C" fn(bool));
}
#[cfg(target_os = "macos")]
extern "C" fn mac_callback(sleeping: bool) {
    notify(sleeping);
}

#[cfg(windows)]
#[repr(C)]
struct Parameters {
    callback: unsafe extern "system" fn(*mut std::ffi::c_void, u32, *mut std::ffi::c_void) -> u32,
    context: *mut std::ffi::c_void,
}
#[cfg(windows)]
unsafe impl Sync for Parameters {}
#[cfg(windows)]
unsafe extern "system" fn win_callback(
    _: *mut std::ffi::c_void,
    event: u32,
    _: *mut std::ffi::c_void,
) -> u32 {
    match event {
        4 => notify(true),
        7 | 18 => notify(false),
        _ => {}
    }
    0
}
#[cfg(windows)]
#[link(name = "PowrProf")]
extern "system" {
    fn PowerRegisterSuspendResumeNotification(
        flags: u32,
        recipient: *const Parameters,
        handle: *mut *mut std::ffi::c_void,
    ) -> u32;
}
