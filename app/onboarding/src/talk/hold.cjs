/**
 * One press of the talk key, from down to up. Times are milliseconds on any steady clock. What it hears comes from the key
 * program (native/): that the key went down or up, that Escape did, and that some other key or a mouse button did, never which.
 *
 * `step` is told what to do: start, show, send, drop (tap, escape, other) or keep (long, interrupted).
 */
const RULES = {
  /** Shorter than this is a tap: the system keeps its own meaning for one, and nothing is sent. */
  tap: 500,
  /** The mark waits this long, so a tap does not flash it. */
  showAfter: 150,
  /** Another key this soon means a shortcut was wanted. Later it is a brushed key, and the talking goes on. */
  shortcut: 1000,
  /** Another key was seen just before the key came up. If it was Escape, word of that arrives within this. */
  settle: 60,
  /** The microphone is never open longer than this. */
  longest: 15 * 60_000,
};

class Hold {
  constructor(step, { now = () => performance.now(), rules = RULES } = {}) {
    Object.assign(this, { step, now, rules, from: null, otherAt: -Infinity, timers: [] });
  }
  get held() { return this.from !== null; }

  down() {
    if (this.held) return;
    this.from = this.now();
    this.otherAt = -Infinity;
    this.ending = false;
    this.after(this.rules.showAfter, () => this.step('show'));
    this.after(this.rules.longest, () => this.end('keep', 'long'));
    this.step('start');
  }
  up() {
    if (!this.held || this.ending) return;
    const held = this.now() - this.from, wait = this.rules.settle - (this.now() - this.otherAt);
    const go = () => (held < this.rules.tap ? this.end('drop', 'tap') : this.end('send'));
    if (wait <= 0) return go();
    this.ending = true;
    this.after(wait, go);
  }
  escape() { if (this.held) this.end('drop', 'escape'); }
  other() {
    if (!this.held || this.ending) return;
    if (this.now() - this.from < this.rules.shortcut) return this.end('drop', 'other');
    this.otherAt = this.now();
  }
  /** The key can no longer be believed: the computer sleeps, another key was chosen, the key program is gone. */
  interrupt() { if (this.held) this.end('keep', 'interrupted'); }

  after(ms, fn) { this.timers.push(setTimeout(fn, ms)); }
  end(what, why) {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.from = null;
    this.step(what, why);
  }
}
module.exports = { Hold, RULES };
