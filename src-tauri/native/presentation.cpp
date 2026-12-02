#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <objbase.h>
#include <shobjidl.h>
#include <wtsapi32.h>

static bool session_unlocked() {
    LPWSTR buffer = nullptr;
    DWORD bytes = 0;
    if (!WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
                                     WTSSessionInfoEx, &buffer, &bytes)) {
        return false;
    }
    const WTSINFOEXW *info = reinterpret_cast<const WTSINFOEXW *>(buffer);
    const bool unlocked = info && bytes >= sizeof(*info) && info->Level == 1 &&
                          info->Data.WTSInfoExLevel1.SessionState == WTSActive &&
                          info->Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_UNLOCK;
    WTSFreeMemory(buffer);
    return unlocked;
}

static bool is_uncloaked(HWND window) {
    DWORD cloaked = 0;
    return SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked))) && !cloaked;
}

extern "C" bool pancake_pet_pointer_sample(void *handle, double *x, double *y, bool *buttons_down) {
    HWND window = static_cast<HWND>(handle);
    if (!IsWindowVisible(window) || IsIconic(window) || !is_uncloaked(window) ||
        !x || !y || !buttons_down) {
        return false;
    }
    POINT cursor = {};
    RECT client = {};
    if (!GetCursorPos(&cursor) || !ScreenToClient(window, &cursor) ||
        !GetClientRect(window, &client) || client.right <= 0 || client.bottom <= 0) {
        return false;
    }
    *x = static_cast<double>(cursor.x) / client.right;
    *y = static_cast<double>(cursor.y) / client.bottom;
    *buttons_down = GetAsyncKeyState(VK_LBUTTON) < 0 || GetAsyncKeyState(VK_RBUTTON) < 0 ||
                    GetAsyncKeyState(VK_MBUTTON) < 0 || GetAsyncKeyState(VK_XBUTTON1) < 0 ||
                    GetAsyncKeyState(VK_XBUTTON2) < 0;
    return true;
}

static DWORD pet_pointer_styles(DWORD styles, bool passthrough) {
    // Keep the DWM layer stable when changing only mouse routing.
    styles |= WS_EX_LAYERED;
    return passthrough ? styles | WS_EX_TRANSPARENT : styles & ~static_cast<DWORD>(WS_EX_TRANSPARENT);
}

static LRESULT CALLBACK pet_pointer_subclass(HWND window, UINT message, WPARAM wparam, LPARAM lparam,
                                            UINT_PTR id, DWORD_PTR passthrough) {
    if (message == WM_NCDESTROY) {
        RemoveWindowSubclass(window, pet_pointer_subclass, id);
    } else if (message == WM_STYLECHANGING && static_cast<UINT>(wparam) == static_cast<UINT>(GWL_EXSTYLE)) {
        // Tao reapplies the full extended style when showing and hiding the window.
        auto *styles = reinterpret_cast<STYLESTRUCT *>(lparam);
        styles->styleNew = pet_pointer_styles(styles->styleNew, passthrough != 0);
    }
    return DefSubclassProc(window, message, wparam, lparam);
}

extern "C" bool pancake_set_pet_pointer_passthrough(void *handle, bool enabled) {
    HWND window = static_cast<HWND>(handle);
    constexpr UINT_PTR pet_pointer_subclass_id = 1;
    if (!SetWindowSubclass(window, pet_pointer_subclass, pet_pointer_subclass_id, enabled)) {
        return false;
    }
    SetLastError(ERROR_SUCCESS);
    const LONG_PTR previous = GetWindowLongPtrW(window, GWL_EXSTYLE);
    if (previous == 0 && GetLastError() != ERROR_SUCCESS) {
        return false;
    }
    // Layered windows route WS_EX_TRANSPARENT through to other apps.
    const LONG_PTR next = pet_pointer_styles(static_cast<DWORD>(previous), enabled);
    if (previous == next) {
        return true;
    }
    SetLastError(ERROR_SUCCESS);
    if (SetWindowLongPtrW(window, GWL_EXSTYLE, next) == 0 && GetLastError() != ERROR_SUCCESS) {
        return false;
    }
    return SetWindowPos(window, nullptr, 0, 0, 0, 0,
                        SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
}

static bool on_current_desktop(IVirtualDesktopManager *manager, HWND window) {
    BOOL current = FALSE;
    return SUCCEEDED(manager->IsWindowOnCurrentVirtualDesktop(window, &current)) && current;
}

static bool share_current_desktop(IVirtualDesktopManager *manager, HWND pet, HWND overlay) {
    if (!on_current_desktop(manager, pet)) {
        return false;
    }
    if (on_current_desktop(manager, overlay)) {
        return true;
    }
    GUID desktop = {};
    return SUCCEEDED(manager->GetWindowDesktopId(pet, &desktop)) &&
           SUCCEEDED(manager->MoveWindowToDesktop(overlay, desktop)) &&
           on_current_desktop(manager, overlay);
}

extern "C" bool pancake_show_coin_shower(void *pet_handle, void *overlay_handle) {
    HWND pet = static_cast<HWND>(pet_handle);
    HWND overlay = static_cast<HWND>(overlay_handle);
    constexpr LONG_PTR click_through = WS_EX_TRANSPARENT | WS_EX_LAYERED;
    if ((GetWindowLongPtrW(overlay, GWL_EXSTYLE) & click_through) != click_through) {
        return false;
    }
    IVirtualDesktopManager *manager = nullptr;
    if (FAILED(CoCreateInstance(CLSID_VirtualDesktopManager, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&manager)))) {
        return false;
    }
    bool visible = false;
    if (on_current_desktop(manager, pet)) {
        // An initially hidden overlay may become known to the desktop manager only after ShowWindow.
        share_current_desktop(manager, pet, overlay);
        ShowWindow(overlay, SW_SHOWNA);
        visible = share_current_desktop(manager, pet, overlay) &&
                  IsWindowVisible(overlay) && is_uncloaked(overlay);
        if (!visible) {
            ShowWindow(overlay, SW_HIDE);
        }
    }
    manager->Release();
    return visible;
}

extern "C" void pancake_hide_coin_shower(void *handle) {
    ShowWindow(static_cast<HWND>(handle), SW_HIDE);
}

extern "C" bool pancake_can_present(void *handle) {
    HWND window = static_cast<HWND>(handle);
    if (!IsWindowVisible(window) || IsIconic(window) ||
        !MonitorFromWindow(window, MONITOR_DEFAULTTONULL) || !session_unlocked()) {
        return false;
    }
    if (!is_uncloaked(window)) {
        return false;
    }
    IVirtualDesktopManager *manager = nullptr;
    if (FAILED(CoCreateInstance(CLSID_VirtualDesktopManager, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&manager)))) {
        return false;
    }
    const bool current = on_current_desktop(manager, window);
    manager->Release();
    return current;
}
