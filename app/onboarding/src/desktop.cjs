// The desktop shell's decisions, kept out of main.cjs so they can be tested without Electron.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { t, isLang } = require('../ui/i18n.js');

/** What a page of this app may ask the main process for: the setup screens everything, the start screen only
 * "start", "setup" and its "language", anything else (AHI's own pages included) nothing. */
function allowedCall(pageUrl, method, { setupUrl, startUrl }) {
  if (pageUrl === setupUrl) return true;
  if (pageUrl === startUrl) return method === 'start' || method === 'setup' || method === 'language';
  return false;
}

/** The first window at launch, a launch right after an update included: a finished setup goes straight to AHI (the
 * start screen starts it, or the login item starts it hidden); only an unfinished one shows the setup screens. Started at
 * login where AHI lives on a server, this app is there for hold to talk alone, and opens nothing; opened again by hand it
 * then shows that window, or nothing would be seen to happen. */
function firstWindow({ completed, hiddenStart, talks = false, again = false }) {
  if (again && talks && !completed) return 'talk';
  return completed ? (hiddenStart ? 'hidden' : 'start') : hiddenStart && talks ? 'none' : 'setup';
}

/** Sign the AHI window in with the owner's key through the server's own login (it sets its own session cookie in
 * the window's cookie store), and confirm the session holds. `fetcher` is the window session's fetch, so the cookie
 * lands where the window reads it. Call it only after the server proved it is this home's (ahi-runtime serves()).
 * Resolves 'already' or 'signed-in'; anything else throws a reason for the start screen (never an unsigned window).
 * No redirects (a 307 would carry the key elsewhere) and every request is bounded in time. */
async function signIn(fetcher, url, token, timeoutMs = 10000, lang = 'en') {
  if (!token) throw Error(t(lang, 'signin.noKey'));
  // credentials: 'include' = send and keep this session's cookies (Electron's fetch keeps none by default).
  const ask = async (pathname, extra = {}) => {
    try { return await fetcher(new URL(pathname, url).href, { credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), ...extra }); }
    catch { throw Error(t(lang, 'signin.noAnswer')); }
  };
  if ((await ask('ui/session')).ok) return 'already';
  const login = await ask('ui/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) });
  if (!login.ok) throw Error(login.status === 401 ? t(lang, 'signin.rejected') : t(lang, 'signin.failed', { status: login.status }));
  if (!(await ask('ui/session')).ok) throw Error(t(lang, 'signin.notKept'));
  return 'signed-in';
}

/** The owner's language as AHI's Settings saved it (the signed-in window's session), or null when unknown. The
 * desktop app follows it: tray menu, dialogs and the start screen. Bounded and never throws. */
async function sessionLanguage(fetcher, url, timeoutMs = 5000) {
  try {
    const res = await fetcher(new URL('ui/session', url).href, { credentials: 'include', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const lang = (await res.json())?.user?.language;
    return isLang(lang) ? lang : null;
  } catch { return null; }
}

/** Linux has no login-item API: an XDG autostart entry that starts the AppImage hidden. Removed when off. */
async function linuxAutostart(on, { appImage = process.env.APPIMAGE, dir = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart') } = {}) {
  const file = path.join(dir, 'ahi.desktop');
  if (!on || !appImage) return fs.rm(file, { force: true });
  await fs.mkdir(dir, { recursive: true });
  const quoted = `"${appImage.replace(/(["`$\\])/g, '\\$1')}"`;
  await fs.writeFile(file, `[Desktop Entry]\nType=Application\nName=AHI\nComment=Keeps AHI running\nExec=${quoted} --hidden\nX-GNOME-Autostart-enabled=true\n`);
}

module.exports = { allowedCall, firstWindow, signIn, sessionLanguage, linuxAutostart };
