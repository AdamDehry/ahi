/** The key that is held, and the small program that watches it (native/): a word a line, and it ends with this app. */
const { spawn, execFile } = require('node:child_process');

/** The first is the one to begin with. Fn is not reported by most keyboards for Windows, so there it is Right Ctrl. */
const KEYS = { darwin: ['fn', 'right-option', 'right-command'], win32: ['right-ctrl', 'right-alt'] };
const AGAIN = [500, 2000, 5000, 15_000, 60_000];

class KeyProgram {
  /** heard: down, up, esc, other, missed, lost. denied: the system does not let it listen. */
  constructor({ file, heard, denied = () => {}, start = spawn, again = AGAIN }) {
    Object.assign(this, { file, heard, denied, start, again, child: null, tries: 0 });
  }
  /** check or ask, by a program started just now: one that was refused stays refused for as long as it runs. */
  ask(what) {
    return new Promise((ok) => execFile(this.file, [what], { timeout: 10_000, windowsHide: true }, (_e, out) => ok(String(out ?? '').trim() === 'granted')));
  }
  watch(key) {
    if (this.child && this.key === key) return;
    this.stop();
    this.key = key;
    this.open();
  }
  open() {
    const child = (this.child = this.start(this.file, ['watch', this.key], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
    let rest = '', refused = false;
    child.stdin.on('error', () => {});
    child.stdout.on('data', (bytes) => {
      const lines = (rest + bytes).split(/\r?\n/);
      rest = lines.pop();
      for (const word of lines) {
        if (this.child !== child) return;
        if (word === 'ready') this.tries = 0;
        else if (word === 'denied') refused = true;
        else if (word) this.heard(word);
      }
    });
    const over = () => {
      if (this.child !== child) return;
      this.child = null;
      this.heard('lost');
      if (refused) this.denied();
      else this.timer = setTimeout(() => this.open(), this.again[Math.min(this.tries++, this.again.length - 1)]);
    };
    child.once('error', over);
    child.once('close', over); // after its last word
  }
  stop() {
    clearTimeout(this.timer);
    const child = this.child;
    this.child = null;
    if (!child) return;
    child.stdin.end();
    child.kill();
  }
}
module.exports = { KeyProgram, KEYS };
