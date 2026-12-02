#import <AppKit/AppKit.h>

bool pancake_play_coins(const char *path) {
    static NSSound *sound;
    NSString *filename = [NSString stringWithUTF8String:path];
    if (!filename) {
        return false;
    }
    NSSound *next = [[NSSound alloc] initWithContentsOfFile:filename byReference:NO];
    if (!next) {
        return false;
    }
    [sound stop];
    sound = next;
    return [sound play];
}
