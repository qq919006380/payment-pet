#import <AppKit/AppKit.h>

void pancake_watch_power(void (*callback)(bool)) {
    NSNotificationCenter *center = [[NSWorkspace sharedWorkspace] notificationCenter];
    [center addObserverForName:NSWorkspaceWillSleepNotification object:nil queue:nil
                   usingBlock:^(NSNotification *note) { (void)note; callback(true); }];
    [center addObserverForName:NSWorkspaceDidWakeNotification object:nil queue:nil
                   usingBlock:^(NSNotification *note) { (void)note; callback(false); }];
}
