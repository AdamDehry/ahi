/**
 * Recordings on this computer until AHI has them. A recording is a file from its first moment, so nothing said is only in
 * memory; its card (the .json beside it) says whose it is, and is there before the microphone opens.
 *
 * `stuck` = why it is not tried by itself any more, a word the Hold to talk window has a sentence for.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const OURS = /^talk-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sameOwner = (a, b) => !!a && !!b && a.userId === b.userId && a.url === b.url;
const plainFile = (file) => { try { return fs.lstatSync(file).isFile(); } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const erase = (file) => { try { fs.rmSync(file, { force: true }); } catch { /* the next start finds it */ } };

const BUSY = ['EPERM', 'EACCES', 'EBUSY'], AGAIN = [10, 30, 80, 200]; // ms
/** Whole or not at all, and for this person's eyes only. On Windows a virus scanner may have the file open for a moment. */
function writeWhole(file, value, { rename = fs.renameSync } = {}) {
  const part = `${file}.part`;
  try {
    fs.writeFileSync(part, JSON.stringify(value), { mode: 0o600 });
    for (let tries = 0; ; tries++) {
      try { return rename(part, file); }
      catch (e) {
        if (!BUSY.includes(e.code) || tries >= AGAIN.length) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, AGAIN[tries]);
      }
    }
  } catch (e) {
    erase(part);
    throw e;
  }
}

class Outbox {
  constructor(dir) {
    this.dir = dir;
    this.items = [];
    this.torn = new Map(); // recordings with a part missing, and why
    this.open();
  }
  /** Finds what is there. No file error leaves here: `broken` says that the folder cannot be used, and it can be tried again. */
  open() {
    let names;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      names = fs.readdirSync(this.dir);
      this.broken = false;
    } catch { return void (this.broken = true); }
    // Only names this program makes: anything else in here is not ours to read, send or delete.
    for (const id of new Set(names.map((f) => f.replace(/\.(json|webm)$/, '')).filter((id) => OURS.test(id)))) {
      let saidAt = Date.now();
      try {
        if (!plainFile(this.audio(id))) { erase(this.card(id)); continue; }
        const { size, mtimeMs } = fs.statSync(this.audio(id));
        if (!size) { this.remove(id); continue; } // the microphone never opened
        saidAt = mtimeMs;
      } catch { /* one that cannot be read is shown, and hides no other */ }
      this.items.push(this.read(id) ?? { id, owner: null, saidAt, seconds: 0, stuck: 'unknown' });
    }
    this.sort();
  }
  static newId() { return `talk-${crypto.randomUUID()}`; }
  audio(id) { return path.join(this.dir, `${id}.webm`); }
  card(id) { return path.join(this.dir, `${id}.json`); }
  read(id) {
    try {
      if (!plainFile(this.card(id))) return null;
      const v = JSON.parse(fs.readFileSync(this.card(id), 'utf8'));
      return v.id === id && Number.isFinite(v.saidAt) ? v : null;
    } catch { return null; }
  }
  /** Null: it cannot be read now, which says nothing of what is in it. */
  sound(id) { try { return fs.readFileSync(this.audio(id)); } catch (e) { return e.code === 'ENOENT' ? Buffer.alloc(0) : null; } }
  /** Is any of its sound on the disk? What cannot be told counts as yes, so that nothing said is thrown away. */
  has(id) { try { return fs.statSync(this.audio(id)).size > 0; } catch (e) { return e.code !== 'ENOENT'; } }
  waiting(owner) { return this.items.filter((i) => !i.stuck && sameOwner(i.owner, owner)); }

  /** Before the microphone opens. Until the key is let go it counts as cut off. Throws when it cannot be kept. */
  begin(id, owner) {
    writeWhole(this.card(id), { id, owner, saidAt: Date.now(), seconds: 0, stuck: 'cut' });
    fs.writeFileSync(this.audio(id), '', { flag: 'wx', mode: 0o600 });
  }
  /** Throws when the disk refuses it. Some of it may be written then. */
  add(id, bytes) {
    try { fs.appendFileSync(this.audio(id), bytes); }
    catch (e) {
      this.tear(id, 'disk');
      throw e;
    }
  }
  /** A part of it is missing, so it never goes by itself. */
  tear(id, why) { if (!this.torn.has(id)) this.torn.set(id, why); }
  /** The microphone has closed on it. What it is now: `stuck` when a part is missing, or its card cannot be written; the first
   * card, which says that it was cut off, then stands for the next start. */
  end(item) {
    const why = this.torn.get(item.id);
    this.torn.delete(item.id);
    let kept = why ? { ...item, stuck: why } : item;
    try { this.put(kept); }
    catch {
      kept = { ...kept, stuck: kept.stuck ?? 'disk' };
      this.show(kept);
    }
    return kept;
  }
  put(item) {
    writeWhole(this.card(item.id), item);
    this.show(item);
  }
  show(item) {
    this.items = [...this.items.filter((i) => i.id !== item.id), item];
    this.sort();
  }
  hold(id, why) {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    const { stuck: _, ...rest } = item, next = why ? { ...rest, stuck: why } : rest;
    try { this.put(next); } catch { this.show(next); }
  }
  /** AHI has it, its owner deleted it, or it was only a tap. */
  remove(id) {
    this.torn.delete(id);
    this.items = this.items.filter((i) => i.id !== id);
    for (const f of [this.card(id), this.audio(id)]) erase(f);
  }
  sort() { this.items.sort((a, b) => a.saidAt - b.saidAt); }
}
module.exports = { Outbox, sameOwner, writeWhole };
