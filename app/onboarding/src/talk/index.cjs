/**
 * Hold to talk, as its owner sees it: on or off, which key, what is missing, and whose AHI it talks to. Off until it is
 * turned on. It has a key of its own to AHI, which only sends voice notes and plays their answers; it is in AHI's
 * Settings under Devices, and signing it out there turns this off.
 *
 * Kept in this app's own folder: talk.json (the key to AHI is sealed by the system's own keychain) and talk/, the
 * recordings AHI does not have yet.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Outbox, sameOwner, writeWhole } = require('./outbox.cjs');
const { Gateway, SignedOut, Said, addressOf, agent, signIn } = require('./gateway.cjs');
const { Hold } = require('./hold.cjs');
const { KeyProgram, KEYS } = require('./keys.cjs');
const { Talker } = require('./talker.cjs');

const LOOK_AGAIN = 15_000;

class HoldToTalk {
  /**
   * program   the key program's file, or null where there is none
   * seal      { can(), close(text) → string, open(string) → text }
   * access    { mic() → granted | denied | unknown, askMic(), openMic(), openKeys() }
   * stage     { mic, speaker, mark(is, word), show(on), escape(when, pressed) }  the part that needs a screen
   * here      () → the AHI this app looks after: { url, proven, code() → one-time code }, or null
   */
  constructor({ dir, platform = process.platform, version, program, seal, access, stage, here, changed = () => {}, fetcher, keyProgram, log = () => {} }) {
    Object.assign(this, { dir, platform, seal, access, stage, here, changed, fetcher, log, ua: agent(version, platform) });
    this.keys = KEYS[platform] ?? [];
    this.available = !!program && this.keys.length > 0;
    this.file = path.join(dir, 'talk.json');
    this.state = { on: false, key: this.keys[0] ?? null, account: null };
    this.keyAccess = this.sounding = false;
    this.agent = this.talker = this.error = null;
    this.listen = null; // can AHI hear a note? null = it has not said
    this.shut = new Set(); // locked, asleep
    this.stopping = null; // until the last recording is whole
    this.hold = new Hold((what, why) => this.step(what, why));
    if (!this.available) return;
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.state = { on: v.on === true, key: this.keys.includes(v.key) ? v.key : this.keys[0], account: v.account ?? null };
    } catch { /* never turned on, or not readable: off */ }
    this.program = keyProgram ?? new KeyProgram({ file: program, heard: (word) => this.heard(word), denied: () => this.refused() });
    this.outbox = new Outbox(path.join(dir, 'talk'));
  }
  get on() { return this.available && this.state.on; }
  get owner() { const a = this.state.account; return a && { userId: a.userId, url: a.url }; }
  /** The first thing that is missing, or null: it works. */
  get missing() {
    if (this.outbox.broken) return 'folder';
    if (!this.state.account) return 'account';
    if (this.access.mic() !== 'granted') return 'mic';
    if (!this.keyAccess) return 'keys';
    if (this.listen === false) return 'voice';
    if (!this.agent || !this.trusted) return 'answer';
    return null;
  }
  /** The AHI on this computer is only talked to once it has proven that it is the owner's: another program could have its port. */
  get trusted() {
    const home = this.here();
    return !home || home.url !== this.state.account?.url || home.proven;
  }
  view() {
    const a = this.state.account;
    return {
      available: this.available, platform: this.platform, on: this.on, key: this.state.key, keys: this.keys,
      account: a && { name: a.name, url: a.url }, home: !!this.here(), agent: this.agent?.name ?? null,
      mic: this.available ? this.access.mic() : null, keyAccess: this.keyAccess, listen: this.listen,
      missing: this.on ? this.missing : null, error: this.outbox?.broken ? 'folder' : this.error,
      kept: this.available ? this.outbox.items.map((i) => ({ id: i.id, saidAt: i.saidAt, seconds: i.seconds, why: i.stuck ?? null, mine: sameOwner(i.owner, this.owner) })) : [],
    };
  }
  save() { writeWhole(this.file, this.state); }

  // ── what its owner does ──

  /** Everything it needs is asked for here, one after the other, and at no other time. */
  async turnOn() {
    if (!this.available) return this.view();
    this.state.on = true;
    this.save();
    if (!this.state.account && this.here()) await this.pairHere();
    if (this.access.mic() === 'unknown') await this.access.askMic();
    if (!(await this.program.ask('check'))) await this.program.ask('ask');
    return this.look();
  }
  async turnOff() {
    this.state.on = false;
    this.error = null;
    await this.signOut();
    return this.view();
  }
  setKey(key) {
    if (!this.keys.includes(key)) return this.view();
    this.hold.interrupt();
    this.state.key = key;
    this.save();
    this.start();
    return this.view();
  }
  /** Another AHI: its address, and a code from its Settings, under Devices. */
  async signInTo({ address, code } = {}) {
    const url = addressOf(address);
    if (!url || !String(code ?? '').trim()) return this.fail(url ? 'code' : 'address');
    await this.pair(url, String(code).trim());
    return this.look();
  }
  async askMic() {
    if (this.access.mic() === 'unknown') await this.access.askMic(); else await this.access.openMic();
    return this.look();
  }
  async askKeys() {
    if (!(await this.program.ask('ask'))) await this.access.openKeys();
    return this.look();
  }
  send(id) {
    this.talker?.sendKept(id);
    return this.view();
  }
  remove(id) {
    if (this.outbox?.items.some((i) => i.id === id)) this.outbox.remove(id);
    return this.view();
  }
  fail(word) {
    this.error = word;
    return this.view();
  }

  // ── whose AHI ──

  async pairHere() {
    const home = this.here();
    let code = null;
    if (home?.proven) try { code = await home.code(); } catch (e) { this.log(`Hold to talk got no code: ${e.message}`); }
    if (!code) return this.fail('notRunning');
    await this.pair(home.url, code);
  }
  async pair(url, code) {
    if (!this.seal.can()) return this.fail('noKeychain');
    try {
      const a = await signIn({ url, code, ua: this.ua, fetcher: this.fetcher });
      await this.signOut();
      this.state.account = { url, userId: a.userId, name: a.name, key: this.seal.close(a.key) };
      this.save();
      this.error = null;
    } catch (e) {
      this.log(`Hold to talk could not sign in: ${e.message}`);
      this.fail(e instanceof Said ? (e.message === 'old' ? 'old' : 'code') : 'noAnswer');
    }
  }
  gateway(url, key) { return new Gateway({ url, key, ua: this.ua, fetcher: this.fetcher }); }
  key() {
    try { return this.seal.open(this.state.account.key); } catch { return null; }
  }
  /** Ends the key where it came from too. When that cannot be reached, it stays under Devices there, to be ended there. */
  async signOut() {
    const a = this.state.account, key = a && this.key();
    await this.stop();
    this.state.account = this.agent = this.listen = null;
    this.save();
    if (key) await this.gateway(a.url, key).signOut();
  }

  // ── running ──

  /** Works out what is there and what is missing, and starts or stops to match. */
  async look() {
    clearTimeout(this.again);
    if (!this.on) return this.view();
    if (this.outbox.broken) this.outbox.open();
    this.keyAccess = await this.program.ask('check');
    if (this.state.account && this.trusted) await this.meet();
    if (!this.on) return this.view();
    this.start();
    this.lookLater();
    this.changed();
    return this.view();
  }
  lookLater() {
    clearTimeout(this.again);
    if (!this.on || !this.missing) return;
    this.again = setTimeout(() => void this.look(), LOOK_AGAIN);
    this.again.unref();
  }
  /** Who the notes go to, and whether AHI can hear them. Without an answer, what it said last stands. */
  async meet() {
    const key = this.key();
    if (!key) return this.lost();
    try {
      const { agent: who, listen } = await this.gateway(this.state.account.url, key).about();
      this.agent = who;
      this.listen = listen === true;
      this.error = null;
    } catch (e) {
      if (e instanceof SignedOut) return this.lost();
      this.error = 'noAnswer';
    }
  }
  start() {
    if (!this.on || this.missing || this.shut.size) return void this.stop();
    if (this.stopping) return void this.stopping.then(() => this.start());
    if (!this.talker) {
      this.talker = new Talker({
        outbox: this.outbox, mic: this.stage.mic, speaker: this.stage.speaker, owner: this.owner, agent: this.agent,
        gateway: this.gateway(this.state.account.url, this.key()),
        mark: (is, word) => this.stage.mark(is, word),
        changed: () => this.changed(), signedOut: () => this.lost(),
      });
      this.stage.show(true);
      this.talker.wake();
    }
    this.program.watch(this.state.key);
  }
  /** What is being said is kept, the microphone closes and the key is not watched any more. Asked again meanwhile, it waits for the same end. */
  async stop(why = 'interrupted') {
    this.program?.stop();
    this.hold.interrupt();
    const talker = this.talker;
    this.talker = null;
    if (talker) this.stopping = talker.end(why).finally(() => {
      this.stopping = null;
      this.stage.show(false);
    });
    await this.stopping;
  }
  /** Signed out in AHI's Settings: off, and it says why. */
  lost() {
    this.state = { ...this.state, on: false, account: null };
    try { this.save(); } catch (e) { this.log(`Hold to talk could not write that it was signed out: ${e.message}`); }
    this.agent = this.listen = null;
    this.error = 'signedOut';
    void this.stop('signedOut');
    this.changed();
  }
  /** The AHI on this computer stopped. */
  away() {
    if (this.trusted) return;
    void this.stop();
    this.lookLater();
  }
  /** The screen was locked or the computer sleeps: nothing listens for the key until it is back. */
  shutFor(why, on) {
    if (on) this.shut.add(why); else this.shut.delete(why);
    if (on) void this.stop(); else void this.look();
  }

  heard(word) {
    const does = { down: 'down', up: 'up', esc: 'escape', other: 'other', lost: 'interrupt' }[word];
    if (does) this.hold[does]();
    else if (word === 'missed') this.talker?.mark('note', 'missed'); // Escape could not be watched, so that press was not taken
  }
  step(what, why) {
    this.takeEscape();
    void this.talker?.step(what, why);
  }
  /** What the player says of an answer: sounding, waiting or over. */
  sounds(is) {
    this.sounding = is === 'sounding';
    this.takeEscape();
  }
  /** Escape cancels while the key is held, and stops an answer while one sounds. It then does not also close something in the
   * program in front. At any other time it is not ours. */
  takeEscape() {
    this.stage.escape(this.hold.held ? 'held' : this.sounding ? 'sounding' : null, () => (this.hold.held ? this.hold.escape() : this.hush()));
  }
  hush() { this.talker?.hush(); }
  refused() {
    this.keyAccess = false;
    void this.stop();
    this.lookLater();
    this.changed();
  }
}
module.exports = { HoldToTalk };
