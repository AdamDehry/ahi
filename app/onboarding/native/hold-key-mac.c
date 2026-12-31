/*
 * Tells AHI when one chosen key goes down and up, a word a line, and nothing else.
 *
 *   hold-key check               granted | denied: may it listen for keys?
 *   hold-key ask                 the same, and macOS asks the owner when it never has
 *   hold-key watch <key>         ready, then: down, up, esc, other (some other key or a click, never which), lost
 *                                key: fn, right-option, right-command
 *
 * It asks macOS for modifier keys only, so letters never reach this program, and it listens without taking: a quick tap
 * keeps its own meaning. Only while the key is held does it look whether Escape is down and whether the counts of key
 * presses and clicks have moved. It ends with the app: its input closes.
 */
#include <ApplicationServices/ApplicationServices.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#define ESCAPE 53
#define EVERY 0.02
/* By now the key has been seen down. When it was not, it is up already and its key-up was lost. */
#define SEEN_BY 0.3

static const struct Key { const char *name; CGKeyCode code; uint64_t flag; } KEYS[] = {
    {"fn", 63, kCGEventFlagMaskSecondaryFn},
    {"right-option", 61, 0x40}, /* NX_DEVICERALTKEYMASK: which of the two Option keys */
    {"right-command", 54, 0x10}, /* NX_DEVICERCMDKEYMASK */
};
static const struct Key *key;
static CFMachPortRef tap;
static CFRunLoopTimerRef looking;
static int held, seen, escaped;
static CFAbsoluteTime since;
static uint32_t pressed, clicked;

static void say(const char *word) { puts(word); fflush(stdout); }
static uint32_t count(CGEventType type) { return CGEventSourceCounterForEventType(kCGEventSourceStateHIDSystemState, type); }

static int isDownNow(void) {
    /* The hardware's own word for it, or the login session's: a keyboard may show in only one of them. */
    static const CGEventSourceStateID states[] = {kCGEventSourceStateHIDSystemState, kCGEventSourceStateCombinedSessionState};
    for (int i = 0; i < 2; i++)
        if (key->flag == kCGEventFlagMaskSecondaryFn ? (CGEventSourceFlagsState(states[i]) & key->flag) != 0 : CGEventSourceKeyState(states[i], key->code)) return 1;
    return 0;
}
static void look(CFRunLoopTimerRef timer, void *info);
static void let(const char *word) {
    held = 0;
    if (looking) { CFRunLoopTimerInvalidate(looking); CFRelease(looking); looking = NULL; }
    say(word);
}
static void look(CFRunLoopTimerRef timer, void *info) {
    (void)timer; (void)info;
    if (!held) return;
    if (!escaped && CGEventSourceKeyState(kCGEventSourceStateHIDSystemState, ESCAPE)) { escaped = 1; say("esc"); }
    uint32_t p = count(kCGEventKeyDown), c = count(kCGEventLeftMouseDown);
    if (p != pressed || c != clicked) { pressed = p; clicked = c; say("other"); }
    if (isDownNow()) seen = 1;
    else if (seen || CFAbsoluteTimeGetCurrent() - since > SEEN_BY) let("up");
}
static void press(void) {
    held = 1;
    seen = escaped = 0;
    since = CFAbsoluteTimeGetCurrent();
    pressed = count(kCGEventKeyDown);
    clicked = count(kCGEventLeftMouseDown);
    looking = CFRunLoopTimerCreate(NULL, since + EVERY, EVERY, 0, 0, look, NULL);
    CFRunLoopAddTimer(CFRunLoopGetCurrent(), looking, kCFRunLoopCommonModes);
    say("down");
}
static CGEventRef heard(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *info) {
    (void)proxy; (void)info;
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
        if (held) let("lost"); /* what happened to the key meanwhile is not known */
        CGEventTapEnable(tap, true);
        return event;
    }
    uint64_t flags = CGEventGetFlags(event);
    if ((CGKeyCode)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode) == key->code) {
        uint64_t others = kCGEventFlagMaskCommand | kCGEventFlagMaskControl | kCGEventFlagMaskShift | kCGEventFlagMaskAlternate;
        if (key->code == 61) others &= ~(uint64_t)kCGEventFlagMaskAlternate;
        if (key->code == 54) others &= ~(uint64_t)kCGEventFlagMaskCommand;
        if (flags & key->flag) { if (!held && !(flags & others)) press(); } /* with another already down it is part of a shortcut */
        else if (held) { look(NULL, NULL); if (held) let("up"); }
    } else if (held) say("other");
    return event;
}
static void *untilTheAppIsGone(void *unused) {
    char c;
    while (read(0, &c, 1) > 0) {}
    _exit(0);
    return unused;
}

int main(int argc, char **argv) {
    const char *what = argc > 1 ? argv[1] : "";
    if (!strcmp(what, "check")) { say(CGPreflightListenEventAccess() ? "granted" : "denied"); return 0; }
    if (!strcmp(what, "ask")) { say(CGRequestListenEventAccess() ? "granted" : "denied"); return 0; }
    for (size_t i = 0; argc > 2 && i < sizeof KEYS / sizeof *KEYS; i++) if (!strcmp(argv[2], KEYS[i].name)) key = &KEYS[i];
    if (strcmp(what, "watch") || !key) { fputs("hold-key check | ask | watch <fn|right-option|right-command>\n", stderr); return 2; }
    if (!CGPreflightListenEventAccess()) { say("denied"); return 3; }
    tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionListenOnly, CGEventMaskBit(kCGEventFlagsChanged), heard, NULL);
    if (!tap) { say("denied"); return 3; }
    CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(NULL, tap, 0);
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
    CGEventTapEnable(tap, true);
    pthread_t t;
    if (pthread_create(&t, NULL, untilTheAppIsGone, NULL)) return 4; /* it would stay when the app is gone */
    say("ready");
    CFRunLoopRun();
    return 0;
}
