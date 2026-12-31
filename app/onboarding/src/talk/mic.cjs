/**
 * The microphone as the app sees it. The window (ui/mark.js) opens it on mic-on and says mic-closed once it is closed; a
 * second press may come while the first is still closing, so each recording is kept apart by its id.
 *
 *   say(type, { id })   to the window     add(id, bytes)   to the disk
 *   end()               ends the window, and with it whatever it had open: it did not say in time that it closed
 *   lost()              it closed by itself: unplugged, the window is gone, or the disk takes no more
 *   torn(id)            the window went before it had said that it closed: the end of this one may be missing
 */
const CLOSES_IN = 3000;

class Mic {
  constructor({ say, add, end, lost, torn = () => {}, closesIn = CLOSES_IN }) {
    Object.assign(this, { say, add, end, lost, torn, closesIn, all: new Map() });
  }
  /** May the window have it now? */
  get mayBeOpen() { return [...this.all.values()].some((r) => !r.over); }

  start(id) {
    this.all.set(id, { from: Date.now(), got: false });
    this.say('mic-on', { id });
  }
  /** The seconds recorded, once the file is whole; null when it never ran. */
  stop(id) {
    const r = this.all.get(id);
    if (!r) return Promise.resolve(null);
    if (r.over) return Promise.resolve(this.take(id));
    return new Promise((done) => {
      r.done = done;
      r.timer = setTimeout(() => this.end(), this.closesIn);
      this.say('mic-off', { id });
    });
  }
  sound(id, bytes) {
    const r = this.all.get(id);
    if (!r || r.over || r.fullAt) return;
    r.got = true;
    try { this.add(id, bytes); }
    catch { // the disk is full: it ends here, and what is there is kept
      r.fullAt = Date.now();
      if (!r.done) this.lost();
    }
  }
  /** `seconds` null: it cannot say. What reached the disk by then is what was said. */
  closed(id, seconds = null) {
    const r = this.all.get(id);
    if (!r || r.over) return;
    clearTimeout(r.timer);
    r.over = true;
    const seen = ((r.fullAt ?? Date.now()) - r.from) / 1000;
    r.said = !r.got ? null : r.fullAt ? seen : seconds ?? seen;
    if (r.done) r.done(this.take(id));
    else this.lost();
  }
  /** The window is gone. */
  gone() {
    for (const [id, r] of [...this.all]) {
      if (!r.over) this.torn(id);
      this.closed(id);
    }
  }
  take(id) {
    const { said } = this.all.get(id);
    this.all.delete(id);
    return said;
  }
}
module.exports = { Mic };
