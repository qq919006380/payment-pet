#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>

static bool screen_locked;
static bool session_inactive;

bool pancake_pet_pointer_sample(void *handle, double *x, double *y, bool *buttons_down) {
    NSWindow *window = (__bridge NSWindow *)handle;
    if (!window.visible || window.miniaturized || !window.onActiveSpace ||
        screen_locked || session_inactive || !x || !y || !buttons_down) {
        return false;
    }
    NSRect content = [window contentRectForFrameRect:window.frame];
    if (content.size.width <= 0 || content.size.height <= 0) {
        return false;
    }
    NSPoint cursor = NSEvent.mouseLocation;
    *x = (cursor.x - NSMinX(content)) / content.size.width;
    *y = (NSMaxY(content) - cursor.y) / content.size.height;
    *buttons_down = NSEvent.pressedMouseButtons != 0;
    return true;
}

bool pancake_set_pet_pointer_passthrough(void *handle, bool enabled) {
    NSWindow *window = (__bridge NSWindow *)handle;
    if (!window) {
        return false;
    }
    if (window.ignoresMouseEvents != enabled) {
        window.ignoresMouseEvents = enabled;
    }
    return window.ignoresMouseEvents == enabled;
}

void pancake_join_desktop_spaces(void *handle) {
    NSWindow *window = (__bridge NSWindow *)handle;
    NSWindowCollectionBehavior behavior = window.collectionBehavior;
    behavior &= ~(NSWindowCollectionBehaviorMoveToActiveSpace |
                  NSWindowCollectionBehaviorPrimary | NSWindowCollectionBehaviorAuxiliary |
                  NSWindowCollectionBehaviorFullScreenPrimary | NSWindowCollectionBehaviorFullScreenNone);
    window.collectionBehavior = behavior | NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorCanJoinAllApplications |
                                NSWindowCollectionBehaviorFullScreenAuxiliary;
}

typedef struct {
    double offset_x;
    double offset_y;
    double width;
    double height;
    double pet_width;
} ShowerGeometry;

bool pancake_coin_shower_geometry(void *pet_handle, void *overlay_handle, double anchor_x,
                                 double anchor_y, ShowerGeometry *geometry) {
    NSWindow *pet = (__bridge NSWindow *)pet_handle;
    NSWindow *overlay = (__bridge NSWindow *)overlay_handle;
    // AppKit screen and window frames share one coordinate system in points.
    NSRect content = [pet contentRectForFrameRect:pet.frame];
    NSPoint anchor = NSMakePoint(NSMinX(content) + content.size.width * anchor_x,
                                 NSMaxY(content) - content.size.height * anchor_y);
    NSScreen *screen = pet.screen;
    for (NSScreen *candidate in NSScreen.screens) {
        if (NSPointInRect(anchor, candidate.frame)) {
            screen = candidate;
            break;
        }
    }
    if (!screen) {
        return false;
    }
    NSRect bounds = screen.frame;
    if (bounds.size.width <= 0 || bounds.size.height <= 0) {
        return false;
    }
    *geometry = (ShowerGeometry){anchor.x - NSMinX(bounds), NSMaxY(bounds) - anchor.y,
                                bounds.size.width, bounds.size.height, content.size.width};
    if (overlay) {
        [overlay setFrame:bounds display:NO];
    }
    return true;
}

void pancake_show_coin_shower(void *overlay_handle) {
    NSWindow *overlay = (__bridge NSWindow *)overlay_handle;
    overlay.ignoresMouseEvents = YES;
    [overlay orderFrontRegardless];
}

void pancake_watch_presentation(void) {
    NSDistributedNotificationCenter *distributed = [NSDistributedNotificationCenter defaultCenter];
    NSOperationQueue *main = [NSOperationQueue mainQueue];
    [distributed addObserverForName:@"com.apple.screenIsLocked" object:nil queue:main
                       usingBlock:^(NSNotification *note) { (void)note; screen_locked = true; }];
    [distributed addObserverForName:@"com.apple.screenIsUnlocked" object:nil queue:main
                       usingBlock:^(NSNotification *note) { (void)note; screen_locked = false; }];

    NSNotificationCenter *workspace = [[NSWorkspace sharedWorkspace] notificationCenter];
    [workspace addObserverForName:NSWorkspaceSessionDidResignActiveNotification object:nil queue:main
                      usingBlock:^(NSNotification *note) { (void)note; session_inactive = true; }];
    [workspace addObserverForName:NSWorkspaceSessionDidBecomeActiveNotification object:nil queue:main
                      usingBlock:^(NSNotification *note) { (void)note; session_inactive = false; }];
}

bool pancake_can_present(void *handle) {
    NSWindow *window = (__bridge NSWindow *)handle;
    if (!window.visible || window.miniaturized || !window.onActiveSpace ||
        !(window.occlusionState & NSWindowOcclusionStateVisible) ||
        screen_locked || session_inactive) {
        return false;
    }
    NSDictionary *session = CFBridgingRelease(CGSessionCopyCurrentDictionary());
    if (![session[(__bridge NSString *)kCGSessionOnConsoleKey] boolValue] ||
        [session[@"CGSSessionScreenIsLocked"] boolValue]) {
        return false;
    }
    NSNumber *display = window.screen.deviceDescription[@"NSScreenNumber"];
    return display && !CGDisplayIsAsleep(display.unsignedIntValue);
}
