/** Sound that is still coming in: one channel, 16 bit. Somebody fills it, and one player is fed what is here and what comes. */
class Track {
  constructor(rate) { Object.assign(this, { rate, bytes: 0, whole: false, parts: [], feeds: null, waiting: [] }); }
  get seconds() { return this.bytes / 2 / this.rate; }
  add(bytes) {
    if (this.whole || !bytes.length) return;
    this.bytes += bytes.length;
    if (this.feeds) this.feeds.more(bytes); else this.parts.push(bytes);
    this.wake();
  }
  /** Nothing more comes. */
  finish() {
    if (this.whole) return;
    this.whole = true;
    this.feeds?.whole();
    this.wake();
  }
  /** Waits for the first sound. False = it ended without any. */
  async begins() {
    while (!this.bytes && !this.whole) await new Promise((go) => this.waiting.push(go));
    return this.bytes > 0;
  }
  feed(to) {
    this.feeds = to;
    this.parts.splice(0).forEach((b) => to.more(b));
    if (this.whole) to.whole();
  }
  wake() { this.waiting.splice(0).forEach((go) => go()); }
}
module.exports = { Track };
