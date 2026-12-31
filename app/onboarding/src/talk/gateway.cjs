/** The calls this computer's own talk key may make (the server's src/aloud.ts), and nothing else. */

class SignedOut extends Error {}
class Said extends Error {} // a reason AHI gave in its own words

/** A stream says something at least every ten seconds, and is never longer than AHI keeps one. */
const SILENT = 25_000, STREAM = 16 * 60_000;
/** AHI that takes a question and says nothing for this long is one that is away. */
const STILL = 3000;
/** The computer locks, sleeps or quits. */
const GOODBYE = 1000;

/** An address somebody typed: https, or this very computer. Null when it is neither. */
function addressOf(typed) {
  const s = String(typed ?? '').trim();
  let u;
  try { u = new URL(s.includes('://') ? s : `https://${s}`); } catch { return null; }
  if (!u.hostname || u.username || u.password) return null;
  return u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)) ? u.origin : null;
}
const agent = (version, platform) => `AHI-Talk/${version} (${{ darwin: 'Mac OS X', win32: 'Windows' }[platform] ?? 'Linux'})`;

/** One call. The key goes to this address and nowhere it points on to. Throws when nothing answered. */
async function call(fetcher, url, { method = 'GET', key, ua, json, body, timeout = 20_000, signal, headers } = {}) {
  const res = await fetcher(url, {
    method,
    body: json ? JSON.stringify(json) : body,
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
    headers: { 'User-Agent': ua, ...(key ? { 'X-AHI-Token': key } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
  });
  if (res.status === 401) throw new SignedOut('signed out');
  return res;
}
const words = async (res) => (await res.json().catch(() => null)) ?? {};

/** Trades a one-time code for a key of this computer's own. */
async function signIn({ url, code, ua, fetcher = fetch }) {
  const res = await call(fetcher, `${url}/app/session/code`, { method: 'POST', ua, json: { code, for: 'talk' }, headers: { 'x-ahi-review': '1' } });
  const v = await words(res);
  if (!res.ok) throw new Said(typeof v.error === 'string' ? v.error : `HTTP ${res.status}`);
  // An older AHI knows no talk keys: it signs a browser in instead and hands no key over.
  if (typeof v.key !== 'string' || typeof v.user?.userId !== 'string') throw new Said('old');
  return { url, key: v.key, userId: v.user.userId, name: String(v.user.name ?? '') };
}

class Gateway {
  constructor({ url, key, ua, fetcher = fetch }) {
    Object.assign(this, { url, key, ua, fetcher, stop: new AbortController() });
  }
  call(path, o = {}) { return call(this.fetcher, this.url + path, { key: this.key, ua: this.ua, signal: this.stop.signal, ...o }); }
  async ok(path, o) {
    const res = await this.call(path, o);
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    return res;
  }
  async about() { return (await this.ok('/ui/aloud/about')).json(); }

  /** What became of one try: taken (`heard` = there were words in it), refused (never by itself again), later, offline or out. */
  async send(item, sound, bot) {
    if (!sound.length) return { is: 'refused', why: 'empty' };
    const form = new FormData();
    form.append('audio', new Blob([sound], { type: 'audio/webm' }), 'note.webm');
    for (const [k, v] of Object.entries({ bot, durationSec: String(Math.max(1, Math.round(item.seconds))), clientMessageId: item.id, as: item.owner.userId, agoMs: String(Math.max(0, Date.now() - item.saidAt)) })) form.append(k, v);
    let res;
    // It answers once it has the words.
    try { res = await this.call('/ui/voice-send', { method: 'POST', body: form, timeout: 300_000 }); }
    catch (e) { return { is: e instanceof SignedOut ? 'out' : e.name === 'TimeoutError' ? 'later' : 'offline' }; }
    const v = await words(res);
    if (v.taken === true) return { is: 'taken', heard: !v.warning };
    if (res.status >= 400 && res.status < 500 && ![408, 425, 429].includes(res.status)) return { is: 'refused', why: typeof v.error === 'string' ? v.error : 'refused' };
    return { is: 'later' };
  }
  /** { answers: [{ id, note, sec, rate: still being made, to be had as a stream; parts: recordings, if more than one }], waiting: [note] } */
  async answers(wait) { return (await this.ok(`/ui/aloud?wait=${wait}`, { timeout: (wait + 20) * 1000 })).json(); }
  async audio(id, part, signal) {
    const res = await this.ok(`/ui/aloud/audio/${encodeURIComponent(id)}.${part}`, { timeout: 60_000, signal: AbortSignal.any([this.stop.signal, signal]) });
    return { bytes: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') || 'audio/ogg' };
  }
  /** The sound of an answer as it is made, from byte `from` on. How it ended: whole, cut, aside or stop. Throws when the line broke. */
  async stream(id, from, got, signal) {
    const quiet = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(), SILENT); };
    alive();
    try {
      const res = await this.call(`/ui/aloud/live/${encodeURIComponent(id)}?from=${from}`, { timeout: STREAM, signal: AbortSignal.any([this.stop.signal, signal, quiet.signal]) });
      if (res.status === 404) return 'cut'; // AHI was started again: it has the note, or makes the answer anew
      if (!res.ok) throw Error(`HTTP ${res.status}`);
      const text = new TextDecoder();
      let rest = '', ends = false;
      for await (const bytes of res.body) {
        alive();
        const lines = (rest + text.decode(bytes, { stream: true })).split('\n');
        rest = lines.pop();
        for (const line of lines) {
          if (line === 'event: end') ends = true;
          else if (line.startsWith('data: ')) {
            if (ends) return line.slice(6);
            got(Buffer.from(line.slice(6), 'base64'));
          }
        }
      }
      throw Error('it broke off');
    } finally { clearTimeout(timer); }
  }
  /** False = it is not this computer's to play, or not any more. */
  async may(json, timeout) {
    const res = await this.call('/ui/aloud/playing', { method: 'POST', json, timeout });
    if (res.status === 409) return false;
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    return true;
  }
  playing(id, ahead, timeout) { return this.may({ id, ahead }, timeout); }
  /** Asked all the while it plays: a call may have begun. */
  still(id) { return this.may({ id, still: true }, STILL); }
  async tell(what, json) {
    const res = await this.call(`/ui/aloud/${what}`, { method: 'POST', json });
    if (!res.ok && res.status !== 409) throw Error(`HTTP ${res.status}`);
  }
  played(id, heard) { return this.tell('played', { id, heard }); }
  /** Its stream broke off after this many seconds: the finished note is wanted. */
  broke(id, sec) { return this.tell('broke', { id, sec }); }
  /** Ends this key where it came from. True once it is not good there any more. */
  async signOut() {
    try { return (await this.call('/ui/aloud/out', { method: 'POST', json: {}, timeout: 8000 })).ok; }
    catch (e) { return e instanceof SignedOut; }
  }
  /** Breaks off whatever is on its way, and says in one short try that these were not heard: the phone then says them at once. */
  async leave(ids) {
    this.stop.abort();
    await Promise.allSettled(ids.map((id) => call(this.fetcher, `${this.url}/ui/aloud/played`, { method: 'POST', key: this.key, ua: this.ua, json: { id, heard: false }, timeout: GOODBYE })));
  }
}
module.exports = { Gateway, SignedOut, Said, addressOf, agent, signIn };
