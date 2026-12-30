/* ============================================================
   ios.ts — the app always fits the iPhone screen.

   On iPhone the app zoomed in or out "on its own". It was not on its own:
   iOS zooms the page in whenever a text field with a font-size under 16px
   takes focus, and leaves it zoomed after the keyboard closes. Every field
   in the app was under 16px (composer 15, add-bill 14, settings 13, the
   call's drop line 14, clipboard 15), so every tap into one zoomed.
   Android never auto-zooms on focus, which is why the S25 was fine.

   The fix is iPhone-only, so Android renders exactly as before:
   - `html.ios` (set here, at boot) lifts every text field to 16px
     (app.css, --fs-field-ios) and pins text-size-adjust, so rotating the
     phone does not inflate the type either.
   - The viewport gains maximum-scale=1. Since iOS 10 Safari ignores it for
     the user's own pinch-zoom (accessibility stays intact) but honours it
     for focus zoom — a second guard for any field added later at 14px.
   - When the keyboard closes, the page is put back at the top. The shell
     is a fixed 100dvh box that never scrolls, but iOS scrolls the window
     to keep a focused field above the keyboard and, in an installed PWA,
     does not always scroll it back — the app is left shifted up.
   - While the keyboard is up, the app ends where the keyboard begins.
     Android shortens the page itself (interactive-widget=resizes-content
     in index.html); iOS only shrinks the visual viewport and slides the
     page up, header included. So the keyboard's height goes into --kb
     (app.css lifts every full-screen layer by it) and the page is put
     back at the top.

   `navigator.userAgent` carries "iPhone"/"iPad" in every iOS browser
   (they are all WebKit); iPadOS in desktop mode reports a Mac with touch.
   ============================================================ */

interface NavLike {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

export function isIOS(nav: NavLike): boolean {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}

/** `content` of the viewport meta with maximum-scale=1 (once, order kept). */
export function withMaxScale(content: string): string {
  if (/maximum-scale\s*=/.test(content)) return content;
  return `${content.trim().replace(/,\s*$/, "")}, maximum-scale=1`;
}

/** Less than this is the bar iOS shows over a hardware keyboard, not a keyboard. */
const KEYBOARD_MIN_PX = 80;

/** Height the on-screen keyboard covers; 0 when it is down. */
export function keyboardHeight(pageHeight: number, visibleHeight: number): number {
  const covered = Math.round(pageHeight - visibleHeight);
  return covered > KEYBOARD_MIN_PX ? covered : 0;
}

/** Follows the keyboard, not focus: it can go down with the cursor still in the box. */
function followKeyboard(doc: Document, win: Window): void {
  const vv = win.visualViewport;
  if (!vv) return;
  const root = doc.documentElement;
  let last = 0;
  const follow = () => {
    const zoomed = Math.abs(vv.scale - 1) > 0.01;
    const kb = keyboardHeight(root.clientHeight, vv.height * vv.scale); // zoom shrinks the visible part too
    if (zoomed && kb) return; // leave the layout alone under his fingers; a keyboard that is gone still clears
    const changed = kb !== last;
    const opened = kb > 0 && last === 0;
    last = kb;
    if (changed) {
      root.style.setProperty("--kb", `${kb}px`);
      root.classList.toggle("kb", kb > 0);
    }
    if (!zoomed && (kb || changed) && (win.scrollY || vv.offsetTop)) win.scrollTo(0, 0);
    if (!changed) return;
    win.dispatchEvent(new Event("resize")); // panels placed by measurement re-place, as they do on Android
    // In a long form the field itself may now be under the fold of its own scroller. Only as the keyboard opens:
    // a later height change (suggestions, emoji) must not undo his own scrolling.
    if (opened) doc.activeElement?.scrollIntoView({ block: "nearest" });
  };
  vv.addEventListener("resize", follow);
  vv.addEventListener("scroll", follow);
}

const FIELD = "input, textarea, select, [contenteditable='true']";

export function applyIOSFit(doc: Document = document, win: Window = window): boolean {
  if (!isIOS(win.navigator)) return false;
  doc.documentElement.classList.add("ios");

  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta) meta.content = withMaxScale(meta.content);

  // Keyboard closed (focus left every field): put the page back. Deferred a
  // frame so a tap from one field straight into another is not a "close".
  doc.addEventListener("focusout", () => {
    win.setTimeout(() => {
      const el = doc.activeElement;
      if (el && el.matches?.(FIELD)) return;
      if (win.scrollX !== 0 || win.scrollY !== 0) win.scrollTo(0, 0);
    }, 50);
  });
  followKeyboard(doc, win);
  return true;
}
