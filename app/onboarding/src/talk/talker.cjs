/**
 * The whole of it: a held key becomes a recording, the recording a voice note, the note's answer sound in the room.
 *
 * One is made for each sign-in and ends with it. Its gateway and its owner never change, so nothing begun for one person
 * can go on for another: `end` closes the microphone and the sound, and what is still on its way finds `ended`.
 *
 *   mic      { start(id), stop(id) → seconds, or null when it never ran }  open from start to stop and at no other time
 *   speaker  { play(sound, dry) → end, enough or no: heard to its end, stopped after some of it, or not heard; pause(), resume(), stop() }
 *            sound: a note as its recordings [{ bytes, mime }], or a Track that is still coming in; dry: for minutes no more came
 *   mark     told what the small mark on the screen says of a recording: none, recording, sent, or note with a word for it.
 *            That an answer sounds is the player's to say.
 */
const { Outbox, sameOwner } = require('./outbox.cjs');
const { SignedOut } = require('./gateway.cjs');
const { RULES } = require('./hold.cjs');
const { Track } = require('./track.cjs');

const PACE = {
  retry: [2, 4, 8, 15, 30, 60].map((s) => s * 1000),
  poll: 25, // seconds
  /** Right before an answer plays AHI has this long to say it is still this computer's. */
  yes: 1500,
  /** How often it is asked, while an answer plays, whether it still may: a call may begin. */
  ask: 800,
  /** Without a word from AHI for this long, what plays falls silent. */
  alone: 10_000,
  /** A stream that broke is taken up again after these. What is here already plays meanwhile. */
  again: [200, 500, 1000, 2000, 4000, 8000],
  /** A stream that never brings its first sound is a broken one after this. */
  first: 60_000,
  /** How often AHI is told that an answer was heard, when it does not answer. */
  told: [1000, 3000, 6000],
};
/** While nobody knows how long one still being made will be: three minutes, and the longest silence in it (ui/mark.js QUIET). */
const LONG = 180, QUIET = 5 * 60;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One answer, from the offer to its end. */
class Turn {
  constructor(offer) {
    this.offer = offer;
    /** Not to be played (any more): stopped here (byHim), stopped by AHI (elsewhere), or AHI is away (alone). */
    this.off = null;
    this.gone = new AbortController();
    this.note = null; // its recordings, on their way
    this.live = null; // of one still being made: { track, end: how it ended }
  }
  get sec() {
    if (!this.offer.rate) return this.offer.sec;
    const { whole, seconds } = this.live?.track ?? { seconds: 0 };
    return whole ? seconds : Math.max(seconds, LONG) + QUIET;
  }
  /** What is still on its way is not wanted, and whoever waits for it waits no longer. */
  cancel() {
    this.gone.abort();
    this.live?.track.finish();
  }
}

class Talker {
  constructor({ outbox, mic, speaker, gateway, owner, agent, mark = () => {}, changed = () => {}, signedOut = () => {}, pace }) {
    Object.assign(this, { outbox, mic, speaker, gateway, owner, agent, changed, signedOut, onMark: mark, pace: { ...PACE, ...pace } });
    this.ended = this.held = this.sending = this.sendAgain = this.listening = false;
    this.recording = this.speaking = this.claiming = null;
    this.closing = this.retryAt = 0;
    this.asked = new Set(); // notes sent whose answer has not come
    this.early = new Set(); // notes whose answer came before AHI had finished saying it has the note
    this.queue = [];
    this.quiet = [];
    this.closes = new Set(); // recordings the microphone is still closing on
    this.unsaid = null; // a note that waits for the microphone to close
  }
  /** While the microphone is open the mark says so and nothing else: it is how a person knows that they are recorded. */
  mark(is, word) {
    if (this.ended) return;
    if (is !== 'recording' && (this.recording || this.closing)) {
      if (is === 'note') this.unsaid = word;
      return;
    }
    if (is !== 'note' && is !== 'recording' && this.unsaid) [is, word] = ['note', this.unsaid];
    if (is === 'note') this.unsaid = null;
    this.onMark(is, word);
  }
  /** The key is down, or the microphone is still closing: whatever plays waits. */
  get isListening() { return this.held || this.closing > 0; }
  /** The answers that are this computer's: the one that plays and those after it. */
  get turns() { return [...(this.speaking ? [this.speaking] : []), ...this.queue]; }

  /** On start: what was kept goes, and an answer still due is heard. */
  wake() {
    this.retryAt = 0;
    this.deliver();
    this.listen();
  }
  /** Over at once, and done when every recording is whole on the disk. word: the last thing the mark says. */
  end(why = 'signedOut', word = null) { return (this.over ??= this.finish(why, word)); }
  async finish(why, word) {
    void this.interrupt(why);
    this.ended = true;
    const unheard = [...this.turns, ...(this.claiming ? [this.claiming] : [])].filter((t) => t.off !== 'elsewhere').map((t) => t.offer.id);
    this.speaker.stop();
    for (const turn of this.turns) turn.cancel();
    this.queue = [];
    clearTimeout(this.retryTimer);
    await Promise.all([...this.closes, this.gateway.leave(why === 'signedOut' ? [] : unheard)]);
    this.onMark(word ? 'note' : 'none', word);
  }
  lose() {
    if (this.ended) return;
    void this.end('signedOut', 'signedOut');
    this.signedOut();
  }

  // ── the key ──

  /** What a Hold says. */
  step(what, why) {
    if (what === 'start') return this.press();
    if (what === 'show') return this.recording && this.mark('recording');
    if (what === 'send') return this.release();
    if (what === 'drop') return this.drop(why);
    return this.interrupt(why);
  }
  press() {
    if (this.ended || this.held) return;
    this.held = true;
    this.speaker.pause();
    const id = Outbox.newId();
    try { this.outbox.begin(id, this.owner); }
    catch { return this.mark('note', 'noDisk'); }
    this.recording = id;
    this.mic.start(id);
  }
  /** Nothing is sent and nothing is kept. Escape silences an answer as well; a tap leaves it talking. */
  drop(why) {
    if (why === 'escape') this.hush();
    return this.close((id) => {
      this.outbox.remove(id);
      this.mark('none');
    }, () => this.speaker.resume());
  }
  /** It ended without the key being let go: what was said is kept, for its owner to decide. */
  interrupt(why) {
    return this.close((id, seconds) => {
      if (!this.holds(id, seconds * 1000 >= RULES.tap)) return this.leaveOut(id);
      this.keep({ id, owner: this.owner, saidAt: Date.now(), seconds, stuck: why });
      this.changed();
    }, () => this.speaker.resume());
  }
  release() {
    this.speaker.stop(); // talked over: heard as far as was wanted
    const saidAt = Date.now();
    return this.close((id, seconds) => {
      if (!this.holds(id, seconds > 0)) return this.leaveOut(id, 'noMic');
      if (!this.keep({ id, owner: this.owner, saidAt, seconds }) || this.ended) return this.changed();
      this.asked.add(id);
      this.mark('sent');
      this.retryAt = 0;
      this.deliver();
      this.changed();
    });
  }
  /** The one way a recording ends: at once for whoever asks next, and then the microphone. */
  close(done, then = () => {}) {
    const closed = this.closeNow(done, then).finally(() => this.closes.delete(closed));
    this.closes.add(closed);
    return closed;
  }
  async closeNow(done, then) {
    const id = this.recording;
    let seconds = null;
    this.recording = null;
    this.held = false;
    this.closing++;
    try { if (id) seconds = await this.mic.stop(id); }
    finally { this.closing--; }
    if (id) done(id, seconds);
    if (this.isListening) return;
    if (!this.ended) then();
    this.quiet.splice(0).forEach((go) => go());
  }
  /** True: it can go. Otherwise it stays here for its owner to decide, and the mark says so. */
  keep(item) {
    const { stuck } = this.outbox.end(item);
    if (stuck) this.mark('note', stuck === 'disk' ? 'notWhole' : 'kept');
    return !stuck;
  }
  /** Is there something to keep? Where the disk refused a part, the file itself says. */
  holds(id, said) { return this.outbox.torn.get(id) === 'disk' ? this.outbox.has(id) : said; }
  /** Nothing of it is there. */
  leaveOut(id, word) {
    if (this.outbox.torn.get(id) === 'disk') word = 'noDisk';
    this.outbox.remove(id);
    this.mark(word ? 'note' : 'none', word);
  }

  // ── sending ──

  async deliver() {
    if (this.ended) return;
    if (this.sending) { this.sendAgain = true; return; }
    this.sending = true;
    clearTimeout(this.retryTimer);
    do {
      this.sendAgain = false;
      await this.sendWaiting();
    } while (this.sendAgain && !this.ended);
    this.sending = false;
    this.changed();
  }
  async sendWaiting() {
    let left = false;
    for (const item of this.outbox.waiting(this.owner)) {
      const sound = this.outbox.sound(item.id);
      const sent = sound ? await this.gateway.send(item, sound, this.agent.id) : { is: 'later' }; // another program has the file
      if (sent.is === 'taken') this.outbox.remove(item.id); // whoever is signed in now
      if (this.ended) return;
      if (sent.is === 'out') return this.lose();
      if (sent.is === 'taken') {
        this.retryAt = 0;
        if (sent.heard) {
          if (!this.early.delete(item.id)) this.asked.add(item.id);
          this.listen();
        } else {
          this.asked.delete(item.id);
          this.mark('note', 'nothingHeard');
        }
      } else if (sent.is === 'refused') {
        this.asked.delete(item.id);
        this.outbox.hold(item.id, sent.why);
        this.mark('note', 'kept');
      } else {
        left = true;
        if (sent.is === 'offline') break; // the ones behind it would do no better
      }
    }
    if (!left) return;
    if (this.retryAt === 0) this.mark('note', 'later');
    this.retryTimer = setTimeout(() => this.deliver(), this.pace.retry[Math.min(this.retryAt++, this.pace.retry.length - 1)]);
  }
  /** Only what was said as this person goes. */
  sendKept(id) {
    const item = this.outbox.items.find((i) => i.id === id);
    if (this.ended || !item || !sameOwner(item.owner, this.owner)) return;
    this.outbox.hold(id, null);
    this.retryAt = 0;
    this.deliver();
    this.changed();
  }

  // ── answers ──

  async listen() {
    if (this.listening || this.ended) return;
    this.listening = true;
    await this.listenWhileWaiting();
    this.listening = false;
    this.changed();
  }
  async listenWhileWaiting() {
    const refused = new Set(); // offers that were not this computer's to play
    const unsent = () => new Set(this.outbox.waiting(this.owner).map((i) => i.id));
    for (let failures = 0; !this.ended; ) {
      try {
        const held = unsent(), sentBefore = [...this.asked].filter((id) => !held.has(id));
        const v = await this.gateway.answers(this.pace.poll);
        if (this.ended) return;
        failures = 0;
        let again = false;
        for (const a of v.answers) if ((await this.take(a)) === false) {
          again ||= refused.has(a.id);
          refused.add(a.id);
        }
        if (again) await sleep(this.pace.retry[0]); // offered and refused over and over: not without a pause
        if (this.ended) return;
        // Its turn is over and nothing came to play: it is in the conversation, and the phone was told.
        const gone = sentBefore.filter((id) => this.asked.has(id) && !v.waiting.includes(id) && !v.answers.some((a) => a.note === id));
        gone.forEach((id) => this.asked.delete(id));
        if (gone.length && !this.speaking && !this.recording) this.mark('note', 'inApp');
        this.changed();
        const still = unsent();
        if (!v.waiting.length && !v.answers.length && [...this.asked].every((id) => still.has(id))) return;
      } catch (e) {
        if (e instanceof SignedOut) return this.lose();
        if (this.ended) return;
        await sleep(this.pace.retry[Math.min(failures++, this.pace.retry.length - 1)]);
      }
    }
  }
  /** Says at once that this computer has the answer, and plays in order. Not a clear yes = not played; false = AHI said no. */
  async take(offer) {
    if (this.ended || this.turns.some((t) => t.offer.id === offer.id)) return;
    const turn = new Turn(offer), ahead = this.turns.reduce((sec, t) => sec + t.sec, 0);
    // Opened while AHI is asked: every way there and back is heard as silence.
    if (!this.queue.length) this.open(turn);
    this.claiming = turn;
    let ours = false;
    try { ours = await this.gateway.playing(offer.id, ahead); }
    finally {
      this.claiming = null;
      if (!ours || this.ended) turn.cancel();
    }
    if (this.ended) return;
    this.asked.delete(offer.note);
    if (this.outbox.waiting(this.owner).some((i) => i.id === offer.note)) this.early.add(offer.note);
    if (!ours) return false;
    this.queue.push(turn);
    this.fetch();
    this.speak();
  }
  /** The next answer is fetched while the one before it plays. */
  fetch() {
    const next = this.queue[0];
    if (next?.offer.rate) this.open(next);
    else if (next) next.note ??= this.fetchNote(next);
  }
  async fetchNote({ offer: { id, parts = 1 }, gone }) {
    const note = [];
    for (let tries = 0; tries < 3 && !gone.signal.aborted; tries++) {
      try {
        while (note.length < parts) note.push(await this.gateway.audio(id, note.length, gone.signal));
        return note;
      } catch (e) { if (e instanceof SignedOut) { this.lose(); break; } }
    }
    return null;
  }
  /** The sound of an answer still being made, as it comes in. */
  open(turn) {
    if (!turn.offer.rate || turn.live) return;
    const track = new Track(turn.offer.rate), first = setTimeout(() => track.bytes || turn.gone.abort(), this.pace.first);
    turn.live = { track, end: this.follow(turn, track).finally(() => { clearTimeout(first); track.finish(); }) };
  }
  /** After a break it goes on where it was. */
  async follow(turn, track) {
    for (let tries = 0; !turn.gone.signal.aborted; ) {
      const had = track.bytes;
      try {
        const end = await this.gateway.stream(turn.offer.id, had, (bytes) => track.add(bytes), turn.gone.signal);
        if (end === 'stop') this.stopTurn(turn, 'elsewhere');
        return end;
      } catch (e) {
        if (e instanceof SignedOut) {
          this.lose();
          return 'stop';
        }
        if (track.bytes > had) tries = 0;
        if (tries >= this.pace.again.length) break;
        await sleep(this.pace.again[tries++]);
      }
    }
    return 'cut';
  }
  stopTurn(turn, why) {
    turn.off = why;
    turn.cancel();
    if (this.speaking === turn) this.speaker.stop();
  }
  /** Escape, and the stop button on the mark. One about to begin does not begin, and keeps nobody waiting. */
  hush() {
    const turn = this.speaking ?? this.claiming;
    if (turn) turn.off = 'byHim';
    this.speaker.stop();
    turn?.cancel();
  }

  async speak() {
    if (this.speaking || !this.queue.length) return;
    this.fetch();
    this.speaking = this.queue.shift();
    this.fetch();
    await this.play(this.speaking);
    this.speaking = null;
    if (!this.ended) this.speak();
  }
  /** Right before it plays: others played first, or somebody talked for minutes, so the phone may have been told. And
   * nothing plays into the microphone, also when the key went down while this was asked. */
  async isStillOurs(id) {
    do {
      while (this.isListening) await new Promise((go) => this.quiet.push(go));
      if (this.ended) return false;
      try { if (!(await this.gateway.playing(id, 0, this.pace.yes))) return false; }
      catch (e) {
        if (e instanceof SignedOut) this.lose();
        return false; // AHI hears nothing more of it, and tells the phone
      }
    } while (this.isListening);
    return !this.ended;
  }
  async play(turn) {
    const { id } = turn.offer, note = await turn.note, track = turn.live?.track;
    let heard = 'no', end = 'whole';
    if (this.ended) return;
    if (!turn.off && (track ? await track.begins() : note)) {
      if (!(await this.isStillOurs(id))) return turn.cancel();
      if (!turn.off) {
        const watch = new AbortController();
        void this.keepAsking(turn, watch.signal);
        heard = await this.speaker.play(track ?? note, () => turn.gone.abort());
        watch.abort();
      }
    }
    if (!turn.off && (heard === 'end' || !track || track.whole)) end = (await turn.live?.end) ?? 'whole';
    else turn.cancel();
    if (this.ended || turn.off === 'elsewhere') return;
    if (turn.off === 'alone') heard = 'no';
    if (!this.recording && heard === 'no' && end === 'whole') this.mark('note', 'notPlayed');
    if (end === 'stop') return;
    // It was on the way to the answer, not the answer: that is still to come.
    if (end === 'aside') return this.awaitMore(turn);
    // Broken off, with more of it wanted: the finished note.
    const again = end === 'cut' && !turn.off && heard !== 'enough' && (heard === 'end' || !track?.bytes);
    void this.report(turn, again, heard !== 'no'); // the next answer does not wait for this
  }
  async report(turn, again, heard) {
    for (const wait of [...this.pace.told, 0]) {
      if (this.ended) return;
      try {
        if (!again) return await this.gateway.played(turn.offer.id, heard);
        await this.gateway.broke(turn.offer.id, turn.live.track.seconds);
        return this.awaitMore(turn);
      } catch (e) {
        if (e instanceof SignedOut) return this.lose();
        await sleep(wait);
      }
    }
  }
  /** A call may begin, and then it is not heard. Nor is it when AHI cannot be asked for long. */
  async keepAsking(turn, over) {
    for (let answered = Date.now(); !over.aborted; await sleep(this.pace.ask)) {
      let why = null;
      try {
        if (!(await this.gateway.still(turn.offer.id))) why = 'elsewhere';
        answered = Date.now();
      } catch (e) {
        if (e instanceof SignedOut) return this.lose();
        if (Date.now() - answered > this.pace.alone) why = 'alone';
      }
      if (why && !over.aborted) return this.stopTurn(turn, why);
    }
  }
  awaitMore(turn) {
    if (this.ended) return;
    this.asked.add(turn.offer.note);
    this.listen();
  }
}
module.exports = { Talker };
