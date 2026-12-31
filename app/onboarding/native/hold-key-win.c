/*
 * Tells AHI when one chosen key goes down and up, a word a line, and nothing else.
 *
 *   hold-key check               granted: Windows asks nobody for this
 *   hold-key watch <key>         ready, then: down, up, esc, other (some other key or a click, never which), missed (this
 *                                press is not taken: Escape could not be watched)
 *                                key: right-ctrl, right-alt
 *
 * Between presses it only looks whether that one key is down, so no other key reaches this program. While it is held, and
 * at no other time, it sees that another key went down, and takes Escape: that cancels here, and does not also close
 * something in the program in front. It ends with the app: its input closes.
 */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdio.h>
#include <string.h>

#define EVERY 20
#define ALTGR_CTRL 0x21D /* the Left Ctrl Windows makes up when AltGr goes down */

static const struct Key { const char *name; int code; } KEYS[] = {{"right-ctrl", VK_RCONTROL}, {"right-alt", VK_RMENU}};
static const struct Key *key;
static HHOOK hook;
static int escaped;

static void say(const char *word) { puts(word); fflush(stdout); }
static int down(int code) { return (GetAsyncKeyState(code) & 0x8000) != 0; }

static LRESULT CALLBACK heard(int code, WPARAM type, LPARAM about) {
    if (code == HC_ACTION) {
        const KBDLLHOOKSTRUCT *k = (const KBDLLHOOKSTRUCT *)about;
        int press = type == WM_KEYDOWN || type == WM_SYSKEYDOWN;
        if (k->vkCode == VK_ESCAPE) {
            if (press && !escaped) { escaped = 1; say("esc"); }
            return 1;
        }
        if (press && k->vkCode != (DWORD)key->code && k->scanCode != ALTGR_CTRL) say("other");
    }
    return CallNextHookEx(NULL, code, type, about);
}
/* Waits a moment, and lets the hook be called meanwhile: Windows calls it on this thread. */
static void rest(void) {
    MSG m;
    MsgWaitForMultipleObjects(0, NULL, FALSE, EVERY, QS_ALLINPUT);
    while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) DispatchMessageW(&m);
}
static int shortcut(void) { return down(VK_SHIFT) || down(VK_LWIN) || down(VK_RWIN) || down(VK_LMENU) || (key->code == VK_RMENU ? down(VK_RCONTROL) : down(VK_LCONTROL)); }
static DWORD WINAPI untilTheAppIsGone(LPVOID unused) {
    char c;
    DWORD got;
    while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), &c, 1, &got, NULL) && got) {}
    ExitProcess(0);
    return unused ? 1 : 0;
}

int main(int argc, char **argv) {
    const char *what = argc > 1 ? argv[1] : "";
    if (!strcmp(what, "check") || !strcmp(what, "ask")) { say("granted"); return 0; }
    for (size_t i = 0; argc > 2 && i < sizeof KEYS / sizeof *KEYS; i++) if (!strcmp(argv[2], KEYS[i].name)) key = &KEYS[i];
    if (strcmp(what, "watch") || !key) { fputs("hold-key check | watch <right-ctrl|right-alt>\n", stderr); return 2; }
    HANDLE t = CreateThread(NULL, 0, untilTheAppIsGone, NULL, 0, NULL);
    if (!t) return 4; /* it would stay when the app is gone */
    CloseHandle(t);
    say("ready");
    for (int was = down(key->code);;) {
        Sleep(EVERY);
        int is = down(key->code);
        if (is && !was && !shortcut()) { /* with another already down it is part of a shortcut */
            int clicked = 0;
            escaped = 0;
            hook = SetWindowsHookExW(WH_KEYBOARD_LL, heard, GetModuleHandleW(NULL), 0);
            say(hook ? "down" : "missed");
            while (down(key->code)) {
                rest();
                if (hook && !clicked && (down(VK_LBUTTON) || down(VK_RBUTTON))) { clicked = 1; say("other"); }
            }
            if (hook) { UnhookWindowsHookEx(hook); say("up"); }
            is = 0;
        }
        was = is;
    }
}
