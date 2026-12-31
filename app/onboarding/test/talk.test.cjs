// Hold to talk without a keyboard, a microphone or a screen: when a press counts, what happens to a recording, and that
// an answer plays only when it may.
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Hold } = require('../src/talk/hold.cjs');
const { Outbox, writeWhole } = require('../src/talk/outbox.cjs');
const { Gateway, SignedOut, addressOf, agent, signIn } = require('../src/talk/gateway.cjs');
const { Talker } = require('../src/talk/talker.cjs');
const { Mic } = require('../src/talk/mic.cjs');
const { HoldToTalk } = require('../src/talk/index.cjs');
const { KeyProgram } = require('../src/talk/keys.cjs');
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, ms = 2000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (ok()) return true; return ok(); };
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ahi-talk-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('when a press counts', () => {
  const rules = { tap: 50, showAfter: 15, shortcut: 100, settle: 10, longest: 400 };
  const press = () => {
    const steps = [];
    return { steps, hold: new Hold((what, why) => steps.push(why ? `${what} ${why}` : what), { rules }) };
  };
  test('held and let go: it starts at once, shows, and is sent', async () => {
    const { steps, hold } = press();
    hold.down();
    assert.deepEqual(steps, ['start']);
    await sleep(70);
    hold.up();
    assert.deepEqual(steps, ['start', 'show', 'send']);
  });
  test('a tap is nothing, and shows nothing', async () => {
    const { steps, hold } = press();
    hold.down();
    await sleep(5);
    hold.up();
    await sleep(30);
    assert.deepEqual(steps, ['start', 'drop tap']);
  });
  test('Escape cancels at any time', async () => {
    const { steps, hold } = press();
    hold.down();
    await sleep(120);
    hold.escape();
    hold.up();
    assert.deepEqual(steps, ['start', 'show', 'drop escape']);
  });
  test('Escape and letting go at one moment: word of Escape comes a little later, and still cancels', async () => {
    const { steps, hold } = press();
    hold.down();
    await sleep(120);
    hold.other();
    hold.up();
    assert.equal(hold.held, true);
    hold.escape();
    await sleep(20);
    assert.deepEqual(steps, ['start', 'show', 'drop escape']);
  });
  test('another key soon is a shortcut; later it is a brushed key and the talking goes on', async () => {
    const one = press(), two = press();
    one.hold.down();
    one.hold.other();
    assert.deepEqual(one.steps, ['start', 'drop other']);
    two.hold.down();
    await sleep(120);
    two.hold.other();
    two.hold.up();
    await sleep(20);
    assert.deepEqual(two.steps, ['start', 'show', 'send']);
  });
  test('never longer than the longest, and never on after the key is lost: kept, not sent', async () => {
    const one = press(), two = press();
    one.hold.down();
    two.hold.down();
    await sleep(60);
    two.hold.interrupt();
    await sleep(400);
    one.hold.up();
    assert.deepEqual(one.steps, ['start', 'show', 'keep long']);
    assert.deepEqual(two.steps, ['start', 'show', 'keep interrupted']);
  });
  test('the key going down twice is one press', () => {
    const { steps, hold } = press();
    hold.down();
    hold.down();
    hold.interrupt();
    assert.deepEqual(steps, ['start', 'keep interrupted']);
  });
});

const OWNER = { userId: 'omer', url: 'https://ahi.example' };
describe('recordings on this computer', () => {
  test('cut off by a crash: found at the next start, whose it is and why it was not sent', () => {
    const id = Outbox.newId(), box = new Outbox(dir);
    box.begin(id, OWNER);
    box.add(id, Buffer.from('sound'));
    const [item] = new Outbox(dir).items;
    assert.deepEqual([item.id, item.owner, item.stuck], [id, OWNER, 'cut']);
    assert.deepEqual(new Outbox(dir).waiting(OWNER), [], 'it does not go by itself');
  });
  test('the microphone never opened before the crash: nothing is kept of it', () => {
    const box = new Outbox(dir);
    box.begin(Outbox.newId(), OWNER);
    assert.deepEqual([new Outbox(dir).items, fs.readdirSync(dir)], [[], []]);
  });
  test('one without its card is kept and never sent as anybody', () => {
    const id = Outbox.newId();
    fs.writeFileSync(path.join(dir, `${id}.webm`), 'sound');
    const box = new Outbox(dir);
    assert.deepEqual([box.items[0].owner, box.items[0].stuck], [null, 'unknown']);
  });
  test('somebody else, or the same name on another AHI, has nothing waiting', () => {
    const box = new Outbox(dir);
    box.put({ id: Outbox.newId(), owner: OWNER, saidAt: 1, seconds: 1 });
    assert.equal(box.waiting(OWNER).length, 1);
    assert.equal(box.waiting({ ...OWNER, userId: 'dina' }).length, 0);
    assert.equal(box.waiting({ ...OWNER, url: 'https://other.example' }).length, 0);
  });
  test('a file somebody else has open for a moment, as on Windows: it is tried again, and not for ever', () => {
    const file = path.join(dir, 'x.json'), busy = () => Object.assign(Error('busy'), { code: 'EPERM' });
    let tries = 0;
    writeWhole(file, { a: 1 }, { rename: (from, to) => { if (++tries < 3) throw busy(); fs.renameSync(from, to); } });
    assert.deepEqual([JSON.parse(fs.readFileSync(file, 'utf8')), tries], [{ a: 1 }, 3]);
    assert.throws(() => writeWhole(file, { a: 2 }, { rename: () => { throw busy(); } }), { code: 'EPERM' });
  });
  test('files of others in the folder are left alone, and a link is not followed', () => {
    const id = Outbox.newId();
    fs.writeFileSync(path.join(dir, 'notes.webm'), 'mine');
    fs.writeFileSync(path.join(dir, 'secret'), 'secret');
    fs.symlinkSync(path.join(dir, 'secret'), path.join(dir, `${id}.webm`));
    assert.deepEqual(new Outbox(dir).items, []);
    assert.ok(fs.existsSync(path.join(dir, 'notes.webm')) && fs.existsSync(path.join(dir, 'secret')));
  });
});

describe('the address and the key', () => {
  test('https, or this very computer; never plain http elsewhere, never with a password in it', () => {
    assert.deepEqual(['ahi.example', 'https://ahi.example/chat?x=1', 'http://127.0.0.1:18789/', 'http://ahi.example', 'https://a:b@localhost', 'file:///etc', '', null].map(addressOf),
      ['https://ahi.example', 'https://ahi.example', 'http://127.0.0.1:18789', null, null, null, null, null]);
  });
  test('it says which computer it is, and nothing of whose', () => {
    assert.equal(agent('0.3.0', 'darwin'), 'AHI-Talk/0.3.0 (Mac OS X)');
    assert.equal(agent('0.3.0', 'win32'), 'AHI-Talk/0.3.0 (Windows)');
  });
  const answer = (status, body) => new Response(JSON.stringify(body), { status });
  test('a code becomes a key that only talks; no redirect is followed with it', async () => {
    const asked = [];
    const v = await signIn({ url: OWNER.url, code: 'ABCD-EFGH', ua: 'x', fetcher: async (u, o) => { asked.push([u, o]); return answer(200, { key: 'k', user: { userId: 'omer', name: 'Omer' } }); } });
    assert.deepEqual(v, { url: OWNER.url, key: 'k', userId: 'omer', name: 'Omer' });
    assert.equal(asked[0][0], 'https://ahi.example/app/session/code');
    assert.deepEqual([JSON.parse(asked[0][1].body), asked[0][1].redirect], [{ code: 'ABCD-EFGH', for: 'talk' }, 'error']);
  });
  test('an older AHI that gives no key is said to be one', () =>
    assert.rejects(signIn({ url: OWNER.url, code: 'x', ua: 'x', fetcher: async () => answer(200, { user: { userId: 'omer' } }) }), { message: 'old' }));
  test('what became of a note', async () => {
    const item = { id: 'n', owner: OWNER, saidAt: Date.now() - 5000, seconds: 2.4 };
    const send = (r) => new Gateway({ url: OWNER.url, key: 'k', ua: 'x', fetcher: async (_u, o) => { form = o.body; if (r instanceof Error) throw r; return r; } }).send(item, Buffer.from('s'), 'michael');
    let form;
    assert.deepEqual(await send(answer(200, { taken: true })), { is: 'taken', heard: true });
    assert.deepEqual([form.get('bot'), form.get('as'), form.get('clientMessageId'), form.get('durationSec'), form.get('audio').type], ['michael', 'omer', 'n', '2', 'audio/webm']);
    assert.ok(Number(form.get('agoMs')) >= 5000);
    assert.deepEqual(await send(answer(200, { taken: true, warning: 'silent' })), { is: 'taken', heard: false });
    assert.deepEqual(await send(answer(413, { error: 'Voice note too large' })), { is: 'refused', why: 'Voice note too large' });
    assert.deepEqual(await send(answer(502, {})), { is: 'later' });
    assert.deepEqual(await send(answer(429, {})), { is: 'later' });
    assert.deepEqual(await send(answer(401, {})), { is: 'out' });
    assert.deepEqual(await send(Error('no network')), { is: 'offline' });
  });
});

describe('the microphone', () => {
  const rig = (closesIn = 1000) => { const log = [], mic = new Mic({ say: (type, { id }) => log.push(`${type} ${id}`), add: (id) => log.push(`disk ${id}`), end: () => { log.push('end'); mic.gone(); }, lost: () => log.push('lost'), closesIn }); return { log, mic }; };
  test('pressed again while the first is still closing: both are whole, and each has its own length', async () => {
    const { mic } = rig();
    mic.start('a');
    mic.sound('a', 'x');
    const a = mic.stop('a');
    mic.start('b');
    mic.sound('a', 'last');
    mic.closed('a', 2);
    assert.equal(await a, 2);
    assert.equal(mic.mayBeOpen, true, 'b is recording');
    mic.sound('b', 'x');
    const b = mic.stop('b');
    mic.closed('b', 3);
    assert.deepEqual([await b, mic.mayBeOpen], [3, false]);
  });
  test('the window does not say that it closed: it is ended, and what reached the disk counts', async () => {
    const { log, mic } = rig(20);
    mic.start('a');
    mic.sound('a', 'x');
    assert.ok((await mic.stop('a')) >= 0.01);
    assert.deepEqual([log.at(-1), mic.mayBeOpen], ['end', false]);
  });
  test('unplugged while talking: said at once, and what was recorded is still there to ask for', async () => {
    const { log, mic } = rig();
    mic.start('a');
    mic.sound('a', 'x');
    mic.closed('a', 4);
    assert.deepEqual([log.at(-1), mic.mayBeOpen, await mic.stop('a'), await mic.stop('a')], ['lost', false, 4, null]);
  });
  test('it never ran: null, and sound that comes too late is not written', async () => {
    const { log, mic } = rig();
    mic.start('a');
    const a = mic.stop('a');
    mic.closed('a', null);
    mic.sound('a', 'x');
    assert.deepEqual([await a, log.includes('disk a')], [null, false]);
  });
});

describe('talking and hearing', () => {
  // Nothing goes on after its test: one that still plays would ask for ever whether it may.
  const begun = [];
  afterEach(() => Promise.all(begun.splice(0).map((t) => t.end())));
  /** Everything around a Talker, with what happened in the order it did. */
  function rig(over = {}) {
    const log = [], marks = [], g = { answers: [], waiting: [], ours: true, sent: { is: 'taken', heard: true }, ...over };
    const outbox = new Outbox(dir);
    const mic = { start: (id) => { log.push('mic on'); g.live = id; outbox.add(id, Buffer.from('sound')); }, stop: async () => { await sleep(g.closes ?? 1); log.push('mic off'); return 'seconds' in g ? g.seconds : 2; } };
    let done = null;
    const speaker = {
      play: (sound, dry) => { log.push('play'); g.sound = sound; g.dry = dry; return new Promise((ok) => { done = ok; if (g.plays !== undefined) setTimeout(() => ok(g.plays), 5); }); },

      pause: () => log.push('pause'), resume: () => log.push('resume'), stop: () => { log.push('stop'); done?.('enough'); done = null; },
    };
    const gateway = {
      send: async (item, sound) => { log.push('send'); if (typeof g.sent === 'function') return g.sent(item, sound); return g.sent; },
      answers: async () => { await sleep(2); if (g.out) throw new SignedOut(); const answers = g.answers.splice(0); return { answers, waiting: [...g.waiting] }; },
      audio: async (id, part) => { if (g.noSound) throw Error('404'); log.push(`audio ${id}.${part}`); return { bytes: Buffer.from('a'), mime: 'audio/ogg' }; },
      stream: async (id, from, got, signal) => g.stream(id, from, got, signal),
      still: async (id) => { log.push(`still ${id}`); return typeof g.still === 'function' ? g.still() : g.still ?? true; },
      broke: async (id, sec) => void log.push(`broke ${id} ${sec}`),
      playing: async (id, ahead) => { log.push(`playing ${id} ${ahead}`); return typeof g.ours === 'function' ? g.ours() : g.ours; },
      played: async (id, heard) => void log.push(`played ${id} ${heard}`),
      leave: async (ids) => void log.push(['closed', ...ids].join(' ')),
    };
    const t = new Talker({ outbox, mic, speaker, gateway, owner: OWNER, agent: { id: 'michael', name: 'Michael' }, mark: (is, word) => marks.push(word ? `${is} ${word}` : is), signedOut: () => log.push('signed out'), pace: { retry: [20, 20], told: [5], again: [5, 5], ask: 10, alone: 60, first: 60, ...over.pace } });
    begun.push(t);
    return { t, g, log, marks, outbox };
  }

  test('held, let go: sent once, the answer plays, and AHI hears that it was heard', async () => {
    const { t, g, log, marks, outbox } = rig({ plays: 'end' });
    t.press();
    t.step('show');
    g.answers = [{ id: 'a', note: g.live, sec: 3 }];
    await t.release();
    assert.ok(await until(() => log.includes('played a true')));
    assert.deepEqual(log.filter((x) => x === 'send').length, 1);
    assert.deepEqual(marks, ['recording', 'sent']);
    assert.deepEqual([outbox.items, fs.readdirSync(dir)], [[], []], 'nothing is left on this computer');
  });
  test('dropped: nothing is sent and nothing is kept; an answer that played goes on', async () => {
    const { t, log } = rig();
    t.press();
    await t.drop('tap');
    assert.deepEqual(log, ['pause', 'mic on', 'mic off', 'resume']);
    assert.deepEqual(fs.readdirSync(dir), []);
  });
  test('cut off by the computer: kept for its owner to decide, and it goes when they say so', async () => {
    const { t, log, marks, outbox } = rig();
    t.press();
    await t.interrupt('interrupted');
    assert.deepEqual([log.includes('send'), outbox.items[0].stuck, marks.at(-1)], [false, 'interrupted', 'note kept']);
    t.sendKept(outbox.items[0].id);
    assert.ok(await until(() => outbox.items.length === 0));
  });
  test('the microphone did not start: said, and nothing sent', async () => {
    const { t, log, marks } = rig({ seconds: null });
    t.press();
    await t.release();
    assert.deepEqual([log.includes('send'), marks.at(-1), fs.readdirSync(dir)], [false, 'note noMic', []]);
  });
  test('no connection: kept, said once, and it goes by itself later', async () => {
    let tries = 0;
    const { t, marks, outbox } = rig({ sent: () => (++tries < 3 ? { is: 'offline' } : { is: 'taken', heard: true }) });
    t.press();
    await t.release();
    assert.ok(await until(() => outbox.items.length === 0));
    assert.deepEqual([tries, marks.filter((m) => m === 'note later').length], [3, 1]);
  });
  test('one that another program has open for a moment is not an empty one: it stays as it was and goes later, and the others go', async (c) => {
    const went = [], { t, outbox } = rig({ sent: (_item, sound) => (went.push(String(sound)), sound.length ? { is: 'taken', heard: true } : { is: 'refused', why: 'empty' }) }), ids = [1, 2].map(() => Outbox.newId());
    ids.forEach((id, i) => { outbox.begin(id, OWNER); outbox.add(id, Buffer.from(`sound ${i}`)); outbox.end({ id, owner: OWNER, saidAt: i + 1, seconds: 1 }); });
    const card = fs.readFileSync(outbox.card(ids[0]), 'utf8'), read = fs.readFileSync, back = () => { fs.readFileSync = read; };
    c.after(back);
    fs.readFileSync = (f, ...a) => { if (f === outbox.audio(ids[0])) throw Object.assign(Error('busy'), { code: 'EBUSY' }); return read(f, ...a); };
    t.deliver();
    await until(() => outbox.items.length === 1 && went.length);
    assert.deepEqual([outbox.items.map((i) => [i.id, i.stuck]), read(outbox.card(ids[0]), 'utf8'), went], [[[ids[0], undefined]], card, ['sound 1']]);
    back();
    assert.ok(await until(() => !outbox.items.length), 'by itself, once it can be read');
    assert.deepEqual(went, ['sound 1', 'sound 0']);
  });
  test('refused: kept with the reason, and not tried again by itself', async () => {
    const { t, log, outbox } = rig({ sent: { is: 'refused', why: 'Voice note too large' } });
    t.press();
    await t.release();
    assert.ok(await until(() => outbox.items[0]?.stuck === 'Voice note too large'));
    await sleep(50);
    assert.equal(log.filter((x) => x === 'send').length, 1);
  });
  test('no words in it: said, and no answer is waited for', async () => {
    const { t, marks } = rig({ sent: { is: 'taken', heard: false } });
    t.press();
    await t.release();
    assert.ok(await until(() => marks.includes('note nothingHeard')));
    assert.equal(t.asked.size, 0);
  });
  test('the phone has it already: it does not play here', async () => {
    const { t, g, log } = rig({ ours: false });
    t.press();
    g.answers = [{ id: 'a', note: g.live, sec: 3 }];
    await t.release();
    assert.ok(await until(() => log.some((x) => x.startsWith('playing'))));
    await sleep(20);
    assert.equal(log.includes('play'), false);
  });
  test('the answer comes while the key is down again: nothing plays into the microphone', async () => {
    const { t, g, log } = rig({ plays: 'end' });
    t.press();
    const first = g.live;
    await t.release();
    t.press();
    g.answers = [{ id: 'a', note: first, sec: 3 }];
    assert.ok(await until(() => log.includes('playing a 0')));
    await sleep(30);
    assert.equal(log.includes('play'), false);
    await t.drop('tap');
    assert.ok(await until(() => log.includes('played a true')));
    assert.ok(log.lastIndexOf('mic off') < log.indexOf('play'));
  });
  test('it could not be heard here: AHI is told so, so the phone says it', async () => {
    const { t, g, log, marks } = rig({ plays: 'no' });
    t.press();
    g.answers = [{ id: 'a', note: g.live, sec: 3 }];
    await t.release();
    assert.ok(await until(() => log.includes('played a false')));
    assert.ok(marks.includes('note notPlayed'));
  });
  test('a tap while an answer plays: it goes on', async () => {
    const { t, g, log } = rig();
    t.press();
    g.answers = [{ id: 'a', note: g.live, sec: 3 }];
    await t.release();
    assert.ok(await until(() => log.includes('play')));
    t.press();
    await t.drop('tap');
    assert.deepEqual(log.filter((x) => !x.startsWith('still')).slice(-4), ['pause', 'mic on', 'mic off', 'resume']);
    t.speaker.stop();
  });
  describe('an answer that is still being made', () => {
    const silent = (_id, _from, _got, signal) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(Error('ended'))));
    const PCM = Buffer.alloc(2000); // a tenth of a second at 10,000 samples a second
    const offer = (note) => ({ id: 'live', note, sec: 0, rate: 10_000 });
    /** Asked and let go, with this offered. */
    async function asked(over, answers = offer) {
      const r = rig(over);
      r.t.press();
      r.g.answers = [].concat(answers(r.g.live));
      await r.t.release();
      return r;
    }
    test('it plays as it comes in, before it is whole, and is heard once it was played to its end', async () => {
      let more;
      const { g, log } = await asked({ plays: undefined, stream: (_id, _from, got) => new Promise((end) => { got(PCM); more = () => { got(PCM); end('whole'); }; }) });
      assert.ok(await until(() => log.includes('play')));
      assert.deepEqual([g.sound.rate, g.sound.seconds, g.sound.whole], [10_000, 0.1, false]);
      const fed = [];
      g.sound.feed({ more: (b) => fed.push(b.length), whole: () => fed.push('whole') });
      more();
      assert.ok(await until(() => fed.includes('whole')));
      assert.deepEqual(fed, [2000, 2000, 'whole'], 'what was here, and what came');
      assert.equal(log.some((x) => x.startsWith('played')), false);
      g.plays = 'end';
    });
    test('the line breaks: it goes on from the byte it has, and nothing comes twice', async () => {
      const from = [];
      const { g, log } = await asked({ plays: 'end', stream: async (_id, at, got) => { from.push(at); got(PCM); if (from.length < 3) throw Error('broke'); return 'whole'; } });
      assert.ok(await until(() => log.includes('played live true')));
      assert.deepEqual([from, g.sound.bytes], [[0, 2000, 4000], 6000]);
    });
    test('it breaks off for good: AHI is told how much was heard, and the finished note plays from its beginning', async () => {
      const { g, log } = await asked({ plays: 'end', stream: async (_id, _from, got) => { got(PCM); return 'cut'; } });
      assert.ok(await until(() => log.includes('broke live 0.1')));
      g.answers = [{ id: 'note', note: 'n', sec: 3, parts: 2 }];
      assert.ok(await until(() => log.includes('played note true')));
      assert.deepEqual([log.filter((x) => x.startsWith('audio')), g.sound.length, log.includes('played live true')], [['audio note.0', 'audio note.1'], 2, false]);
    });
    test('it never brings a sound: the finished note is asked for', async () => {
      const { log } = await asked({ plays: 'end', stream: silent });
      assert.ok(await until(() => log.includes('broke live 0')));
      assert.equal(log.includes('play'), false);
    });
    test('it was on the way to the answer: it plays out, and the answer after it plays too', async () => {
      const { g, log } = await asked({ plays: 'end', stream: async (_id, _from, got) => { got(PCM); return 'aside'; } });
      assert.ok(await until(() => log.includes('play')));
      g.answers = [{ id: 'note', note: 'n', sec: 3 }];
      assert.ok(await until(() => log.includes('played note true')));
      assert.equal(log.some((x) => x.includes('ed live') || x.startsWith('broke')), false, 'nothing is said about the first');
    });
    test('Escape or the stop button: it ends, the stream is let go, and it was heard as far as was wanted', async () => {
      let let_go = false;
      const { t, log } = await asked({ stream: (_id, _from, got, signal) => new Promise((_ok, no) => { got(PCM); signal.addEventListener('abort', () => { let_go = true; no(Error('ended')); }); }) });
      assert.ok(await until(() => log.includes('play')));
      t.hush();
      assert.ok(await until(() => log.includes('played live true')));
      assert.equal(let_go, true);
    });
    test('stopped before its first sound: nobody waits for it, and it does not begin', async () => {
      const { t, log } = await asked({ pace: { first: 5000 }, stream: silent });
      assert.ok(await until(() => t.speaking));
      t.hush();
      assert.ok(await until(() => log.includes('played live false')));
      assert.deepEqual([log.includes('play'), t.speaking], [false, null]);
    });
    test('a call begins: it falls silent, and nothing more is said about it', async () => {
      const { g, log } = await asked({ stream: async (_id, _from, got) => { got(PCM); return 'whole'; } });
      assert.ok(await until(() => log.includes('still live')));
      g.still = false;
      assert.ok(await until(() => log.at(-1) === 'stop' || log.lastIndexOf('stop') > log.indexOf('play')));
      await sleep(30);
      assert.equal(log.some((x) => x.startsWith('played')), false);
    });
    test('AHI is away for long while it plays: it falls silent, and is not called heard', async () => {
      const { g, log } = await asked({ stream: async (_id, _from, got) => { got(PCM); return 'whole'; } });
      assert.ok(await until(() => log.includes('still live')));
      g.still = () => { throw Error('away'); };
      assert.ok(await until(() => log.includes('played live false')));
    });
    test('for minutes nothing more comes: the player says so, and the finished note is wanted', async () => {
      const { g, log } = await asked({ stream: (_id, _from, got, signal) => new Promise((_ok, no) => { got(PCM); signal.addEventListener('abort', () => no(Error('ended'))); }) });
      assert.ok(await until(() => log.includes('play')));
      g.dry();
      assert.ok(await until(() => g.sound.whole));
      g.plays = 'end';
    });
    test('the next one waits for as long as one still being made may take', async () => {
      const { log } = await asked({ stream: silent, pace: { first: 5000 } }, (note) => [offer(note), { id: 'b', note: 'other', sec: 4 }]);
      assert.ok(await until(() => log.includes('playing b 480')));
    });
    test('the stream as AHI sends it: whole events in pieces of any size, and a beat between them', async () => {
      const sent = `:\n\ndata: ${Buffer.from('one').toString('base64')}\n\n:\n\ndata: ${Buffer.from('two').toString('base64')}\n\nevent: end\ndata: whole\n\n`;
      const of = (text, size, status = 200) => new Gateway({ url: OWNER.url, key: 'k', ua: 'x', fetcher: async (u) => { asked = u; return new Response(new ReadableStream({ start(c) { for (let i = 0; i < text.length; i += size) c.enqueue(Buffer.from(text.slice(i, i + size))); c.close(); } }), { status }); } });
      let asked;
      for (const size of [1, 7, 1000]) {
        const got = [];
        assert.equal(await of(sent, size).stream('a', 12, (b) => got.push(String(b)), new AbortController().signal), 'whole');
        assert.deepEqual([got, asked], [['one', 'two'], 'https://ahi.example/ui/aloud/live/a?from=12']);
      }
      await assert.rejects(of(sent.slice(0, 30), 7).stream('a', 0, () => {}, new AbortController().signal), /broke off/);
      assert.equal(await of('', 1, 404).stream('a', 0, () => {}, new AbortController().signal), 'cut');
    });
  });
  test('two answers play one after the other, and the second says how long it waits', async () => {
    const { t, g, log } = rig();
    t.press();
    g.answers = [{ id: 'a', note: g.live, sec: 3 }, { id: 'b', note: 'other', sec: 4 }];
    await t.release();
    assert.ok(await until(() => log.includes('playing b 3')));
    assert.ok(await until(() => log.includes('play')));
    assert.equal(log.filter((x) => x === 'play').length, 1);
    t.speaker.stop();
    assert.ok(await until(() => log.filter((x) => x === 'play').length === 2));
    t.speaker.stop();
  });
  test('signed out elsewhere: the microphone closes, it says so, and nothing more goes', async () => {
    const { t, g, log, marks } = rig({ out: true });
    t.press();
    await t.release();
    assert.ok(await until(() => log.includes('signed out')));
    assert.equal(marks.at(-1), 'note signedOut');
    t.press();
    assert.equal(log.filter((x) => x === 'mic on').length, 1);
    void g;
  });
  test('talking again: a note from the recording before waits until the microphone is closed, then it is said', async () => {
    for (const [sent, word] of [[{ is: 'offline' }, 'later'], [{ is: 'refused', why: 'no' }, 'kept'], [{ is: 'taken', heard: false }, 'nothingHeard']]) {
      const { t, g, marks } = rig({ sent: async () => { await sleep(10); return sent; } });
      t.press();
      await t.release();
      t.press();
      t.step('show');
      await sleep(40);
      assert.equal(marks.at(-1), 'recording', word);
      g.closes = 20;
      const closed = t.drop('tap');
      await sleep(5);
      assert.equal(marks.at(-1), 'recording', 'the microphone is still closing');
      await closed;
      assert.equal(marks.at(-1), `note ${word}`);
      await t.end();
    }
  });
  test('an answer that is offered and refused over and over is not asked for without a pause', async () => {
    const { t, g, log } = rig({ ours: false, pace: { retry: [60, 60] } });
    t.press();
    const answers = [{ id: 'a', note: g.live, sec: 3 }];
    g.answers = { splice: () => answers };
    await t.release();
    await sleep(150);
    const asked = log.filter((x) => x.startsWith('playing')).length;
    assert.ok(asked >= 2 && asked <= 5, `${asked} times`);
  });
  test('ended while an answer plays and another waits: AHI is told at once that neither was heard', async () => {
    const { t, g, log } = rig();
    t.press();
    g.answers = [{ id: 'a', note: g.live, sec: 3 }, { id: 'b', note: 'other', sec: 4 }];
    await t.release();
    assert.ok(await until(() => log.includes('play') && log.includes('playing b 3')));
    await sleep(10);
    await t.end('interrupted');
    assert.ok(log.includes('closed a b'), log.join());
  });
  test('the last try to tell AHI is a short one, on a line of its own', async () => {
    const asked = [], g = new Gateway({ url: OWNER.url, key: 'k', ua: 'x', fetcher: (u, o) => { asked.push([u, o.body]); return new Promise((_ok, no) => o.signal.addEventListener('abort', () => no(o.signal.reason))); } });
    const awake = setInterval(() => {}, 100), began = Date.now(), other = g.answers(1).catch((e) => e.name);
    await g.leave(['a']);
    clearInterval(awake);
    assert.ok(Date.now() - began < 2500);
    assert.deepEqual([asked[1], await other], [['https://ahi.example/ui/aloud/played', '{"id":"a","heard":false}'], 'AbortError']);
  });
  test('ended in the middle of talking: the microphone closes and what was said is kept', async () => {
    const { t, log, outbox } = rig();
    t.press();
    await t.end();
    assert.ok(log.includes('mic off'));
    assert.equal(outbox.items[0].stuck, 'signedOut');
  });
});

describe('hold to talk as its owner sees it', () => {
  /** A stand-in AHI with one code and one key, and a computer that answers what it is told to. */
  function owner(over = {}) {
    const w = { mic: 'unknown', keys: false, listen: true, running: true, good: new Set(), calls: [], log: [], home: true, ...over };
    let made = 0;
    const json = (status, body) => new Response(JSON.stringify(body), { status });
    const fetcher = async (u, o) => {
      const { origin, pathname } = new URL(u), key = o.headers['X-AHI-Token'];
      w.calls.push(`${origin}${pathname}`);
      if (!w.running) throw Error('nobody there');
      if (pathname === '/app/session/code') {
        if (JSON.parse(o.body).code !== 'GOOD-CODE') return json(403, { error: 'no' });
        const k = `ahd_${++made}`;
        w.good.add(k);
        return json(200, { key: k, device: 'd', user: { userId: 'omer', name: 'Omer' } });
      }
      if (!w.good.has(key)) return json(401, {});
      if (pathname === '/ui/aloud/about') return json(200, { user: {}, agent: { id: 'michael', name: 'Michael' }, listen: w.listen, speak: w.listen });
      if (pathname === '/ui/aloud/out') w.good.delete(key);
      return json(200, { answers: [], waiting: [] });
    };
    const program = { ask: async (what) => { w.log.push(what); return what === 'ask' && w.says !== undefined ? (w.keys = w.says) : w.keys; }, watch: (k) => { w.watching = k; }, stop: () => { w.watching = null; } };
    const t = new HoldToTalk({
      dir, platform: w.platform ?? 'darwin', version: '0.3.0', program: w.program === undefined ? '/x/hold-key' : w.program, keyProgram: program, fetcher,
      seal: { can: () => w.sealed !== false, close: (s) => Buffer.from(s).toString('hex'), open: (s) => Buffer.from(s, 'hex').toString() },
      access: { mic: () => w.mic, askMic: async () => { w.log.push('askMic'); w.mic = w.micSays ?? 'granted'; }, openMic: async () => void w.log.push('openMic'), openKeys: async () => void w.log.push('openKeys') },
      stage: { mic: { start: () => {}, stop: async () => 1 }, speaker: { play: async () => 'end', pause() {}, resume() {}, stop() {} }, mark: (is, word) => w.log.push(`mark ${is}${word ? ` ${word}` : ''}`), show: (on) => { w.shown = on; }, escape: (when, pressed) => { w.escape = when; w.pressEscape = pressed; } },
      here: () => (w.home ? { url: 'http://127.0.0.1:18789', proven: w.proven !== false, code: async () => 'GOOD-CODE' } : null),
    });
    return { w, t };
  }
  const saved = () => fs.readFileSync(path.join(dir, 'talk.json'), 'utf8');

  test('off until it is turned on: nothing is asked, watched or called', async () => {
    const { w, t } = owner();
    await t.look();
    assert.deepEqual([t.view().on, w.log, w.calls, w.watching], [false, [], [], undefined]);
    assert.equal(fs.existsSync(path.join(dir, 'talk.json')), false);
  });
  test('turned on: it signs in by itself, asks for the microphone and the key, and then watches Fn', async () => {
    const { w, t } = owner({ says: true });
    const v = await t.turnOn();
    assert.deepEqual([v.on, v.missing, v.error, v.agent, v.account.name, w.watching, w.shown], [true, null, null, 'Michael', 'Omer', 'fn', true]);
    assert.deepEqual(w.log.slice(0, 3), ['askMic', 'check', 'ask']);
    assert.ok(!saved().includes('ahd_1'), 'its key is not in the file as it is');
    await t.stop();
  });
  test('each thing that is missing is named, and nothing watches the key meanwhile', async () => {
    const { w, t } = owner({ micSays: 'denied', says: false, listen: false });
    assert.equal((await t.turnOn()).missing, 'mic');
    w.mic = 'granted';
    assert.equal((await t.look()).missing, 'keys');
    w.keys = true;
    assert.equal((await t.look()).missing, 'voice');
    assert.ok(!w.watching);
    w.listen = true;
    assert.deepEqual([(await t.look()).missing, w.watching], [null, 'fn']);
    await t.stop();
  });
  test('refused before: the system\'s settings are opened, since it will not ask twice', async () => {
    const { w, t } = owner({ micSays: 'denied', says: false });
    await t.turnOn();
    await t.askMic();
    await t.askKeys();
    assert.ok(w.log.includes('openMic') && w.log.includes('openKeys'));
    await t.stop();
  });
  test('turned off: the key to AHI is ended there and forgotten here', async () => {
    const { w, t } = owner({ says: true });
    await t.turnOn();
    const v = await t.turnOff();
    assert.deepEqual([v.on, v.account, w.good.size, w.watching, w.shown], [false, null, 0, null, false]);
  });
  test('on again after a restart, with the key that was chosen', async () => {
    const one = owner({ says: true });
    await one.t.turnOn();
    one.t.setKey('right-option');
    await one.t.stop();
    const two = owner({ keys: true, mic: 'granted', good: one.w.good });
    assert.deepEqual([two.t.on, two.w.calls], [true, []]);
    await two.t.look();
    assert.deepEqual([two.w.watching, two.w.calls.includes('http://127.0.0.1:18789/app/session/code')], ['right-option', false]);
    await two.t.stop();
  });
  test('the AHI on this computer gets the key only once it has proven itself', async () => {
    const { w, t } = owner({ says: true });
    await t.turnOn();
    w.proven = false;
    t.away();
    w.calls.length = 0;
    const v = await t.look();
    assert.deepEqual([v.missing, w.calls, w.watching], ['answer', [], null]);
    w.proven = true;
    assert.equal((await t.look()).missing, null);
    await t.stop();
  });
  test('signed out in Settings: off, and it says why', async () => {
    const { w, t } = owner({ says: true });
    await t.turnOn();
    w.good.clear();
    await t.look();
    const v = t.view();
    assert.deepEqual([v.on, v.account, v.error], [false, null, 'signedOut']);
    assert.ok(!w.watching);
  });
  test('AHI on a server: its address and a code; a wrong one is said, plain http is not taken', async () => {
    const { w, t } = owner({ says: true, home: false });
    assert.equal((await t.turnOn()).missing, 'account');
    assert.equal((await t.signInTo({ address: 'http://ahi.example', code: 'GOOD-CODE' })).error, 'address');
    assert.equal((await t.signInTo({ address: 'ahi.example', code: 'BAD' })).error, 'code');
    const v = await t.signInTo({ address: 'ahi.example', code: 'GOOD-CODE' });
    assert.deepEqual([v.missing, v.error, v.account.url], [null, null, 'https://ahi.example']);
    assert.ok(w.calls.every((c) => c.startsWith('https://ahi.example/')));
    await t.stop();
  });
  test('no safe place for the key: it is not kept at all', async () => {
    const { t } = owner({ says: true, sealed: false });
    const v = await t.turnOn();
    assert.deepEqual([v.account, v.error], [null, 'noKeychain']);
    await t.stop();
  });
  test('locked or asleep: nothing watches the key', async () => {
    const { w, t } = owner({ says: true });
    await t.turnOn();
    t.shutFor('locked', true);
    assert.equal(w.watching, null);
    t.shutFor('asleep', true);
    t.shutFor('asleep', false);
    await t.look();
    assert.equal(w.watching, null, 'awake again, and still locked');
    t.shutFor('locked', false);
    assert.ok(await until(() => w.watching === 'fn'));
    await t.stop();
  });
  /** The small window, as far as a recording goes: pieces come while it is open, the last one a moment after it is told to
   * close, and none once it is gone. */
  async function recording({ tail = 30, closesIn, says = true } = {}) {
    const { w, t } = owner({ says: true });
    let open = null;
    const gone = () => { open = null; mic.gone(); };
    const mic = new Mic({
      say: (type, { id }) => {
        if (type === 'mic-on') { open = id; return; }
        if (says) setTimeout(() => { if (open !== id) return; mic.sound(id, Buffer.from('tail')); open = null; mic.closed(id, 2); }, tail);
      },
      add: (id, bytes) => t.outbox.add(id, bytes), end: gone, lost: () => t.hold.interrupt(), torn: (id) => t.outbox.tear(id, 'interrupted'), closesIn,
    });
    const show = t.stage.show;
    Object.assign(t.stage, { mic, show: (on) => { show(on); if (!on) gone(); } });
    t.hold.rules = { ...t.hold.rules, tap: 5 };
    await t.turnOn();
    t.heard('down');
    await sleep(10);
    const id = open;
    const kept = () => { const next = new Outbox(path.join(dir, 'talk')); return [next.items.map((i) => [String(next.sound(i.id)), i.stuck ?? null]), next.waiting(OWNER_HERE).length]; };
    return { w, t, mic, id, piece: (text) => mic.sound(id, Buffer.from(text)), kept };
  }
  const OWNER_HERE = { userId: 'omer', url: 'http://127.0.0.1:18789' };
  /** The disk takes nothing more of this kind until it is given back. */
  const full = (t, name, when = () => true) => { const real = fs[name]; fs[name] = (...a) => { if (when(...a)) throw Object.assign(Error('full'), { code: 'ENOSPC' }); return real(...a); }; const back = () => { fs[name] = real; }; t.after(back); return back; };

  for (const [what, leave] of [['locked', (t) => t.shutFor('locked', true)], ['locked and then asleep', (t) => { t.shutFor('locked', true); t.shutFor('asleep', true); }], ['quit', () => {}]])
    test(`${what} while talking: the recording keeps its end`, async () => {
      const { t, piece, kept } = await recording();
      for (const p of ['one ', 'two ', 'three ']) piece(p);
      leave(t);
      await t.stop();
      await sleep(50);
      assert.deepEqual(kept(), [[['one two three tail', 'interrupted']], 0]);
    });
  test('locked before the first piece came: the recording is there', async () => {
    const { t, kept } = await recording();
    t.shutFor('locked', true);
    await t.stop();
    await sleep(50);
    assert.deepEqual(kept(), [[['tail', 'interrupted']], 0]);
  });
  test('locked right after the key came up: it is whole, and goes the next time', async () => {
    const { t, piece, kept } = await recording();
    piece('one ');
    t.heard('up');
    t.shutFor('locked', true);
    await t.stop();
    await sleep(50);
    assert.deepEqual(kept(), [[['one tail', null]], 1]);
  });
  test('locked, and the window never says that it closed: it is ended all the same, and what is there does not go by itself', async () => {
    const { t, mic, piece, kept } = await recording({ says: false, closesIn: 40 });
    piece('one ');
    t.heard('up');
    t.shutFor('locked', true);
    await t.stop();
    assert.deepEqual([mic.mayBeOpen, ...kept()], [false, [['one ', 'interrupted']], 0]);
  });
  test('unlocked while the microphone still closes: listening begins again after that', async () => {
    const { w, t, piece } = await recording();
    piece('one ');
    t.shutFor('locked', true);
    t.shutFor('locked', false);
    await sleep(5);
    assert.equal(w.watching, null);
    assert.ok(await until(() => w.watching === 'fn' && w.shown));
    await t.stop();
  });
  test('the disk fills up while talking: it ends at once, is said, and what is there never goes by itself', async (c) => {
    const { w, t, mic, piece, kept } = await recording();
    piece('one ');
    await sleep(500);
    full(c, 'appendFileSync');
    piece('two ');
    assert.equal(t.hold.held, false, 'it does not go on as if all were well');
    t.heard('up');
    assert.ok(await until(() => w.log.at(-1) === 'mark note notWhole'));
    assert.deepEqual([mic.mayBeOpen, ...kept()], [false, [['one ', 'disk']], 0]);
    assert.ok(!w.calls.some((u) => u.endsWith('/ui/voice-send')));
    t.send(t.view().kept[0].id);
    assert.ok(await until(() => w.calls.some((u) => u.endsWith('/ui/voice-send'))), 'its owner may still send it');
    await t.stop();
  });
  test('the disk fills up as the key comes up: the same', async (c) => {
    const { w, t, piece, kept } = await recording();
    piece('one ');
    t.heard('up');
    full(c, 'appendFileSync');
    assert.ok(await until(() => w.log.at(-1) === 'mark note notWhole'));
    assert.deepEqual(kept(), [[['one ', 'disk']], 0]);
    await t.stop();
  });
  test('the disk is too full for its card as well: it is shown now, and the next start does not send it either', async (c) => {
    const { t, piece, kept } = await recording();
    piece('one ');
    await sleep(500);
    const back = [full(c, 'appendFileSync'), full(c, 'writeFileSync')];
    piece('two ');
    assert.ok(await until(() => t.view().kept.length));
    assert.equal(t.view().kept[0].why, 'disk');
    await t.stop();
    back.forEach((b) => b());
    assert.deepEqual(kept(), [[['one ', 'cut']], 0]);
  });
  test('the disk takes nothing at all of it: that is said, and nothing is left', async (c) => {
    const { w, t, piece } = await recording();
    full(c, 'appendFileSync');
    piece('one ');
    assert.ok(await until(() => w.log.at(-1) === 'mark note noDisk'));
    assert.deepEqual(fs.readdirSync(path.join(dir, 'talk')), []);
    await t.stop();
  });
  for (const [what, end, seen = true] of [['the key comes up', (t) => t.heard('up')], ['the computer locks', (t) => t.shutFor('locked', true)], ['the key comes up, and its size cannot be read', (t) => t.heard('up'), false]])
    test(`the disk takes only a part of its very first piece, and ${what}: that part is kept, and never goes by itself`, async (c) => {
      const { w, t, mic, piece, kept } = await recording({ says: false, closesIn: 40 }), append = fs.appendFileSync;
      end(t);
      full(c, 'appendFileSync', (f, bytes) => { append(f, bytes.subarray(0, 3)); return true; });
      const back = seen ? () => {} : full(c, 'statSync', (f) => String(f).endsWith('.webm'));
      piece('one ');
      assert.ok(await until(() => !mic.mayBeOpen && t.view().kept.length));
      back();
      assert.deepEqual([t.view().kept[0].why, ...kept()], ['disk', [['one', 'disk']], 0]);
      assert.ok(!w.calls.some((u) => u.endsWith('/ui/voice-send')));
      await t.stop();
    });
  test('its folder cannot be used: AHI goes on, the window says it, and it works once it can', async () => {
    fs.writeFileSync(path.join(dir, 'talk'), 'somebody else’s');
    const { w, t } = owner({ says: true });
    assert.equal(t.view().error, 'folder');
    assert.deepEqual([(await t.turnOn()).missing, w.watching], ['folder', null]);
    fs.rmSync(path.join(dir, 'talk'));
    const v = await t.look();
    assert.deepEqual([v.error, v.missing, w.watching], [null, null, 'fn']);
    await t.stop();
  });
  test('one recording that cannot be read, one card that cannot be removed: the others are there', (c) => {
    const box = new Outbox(path.join(dir, 'talk')), [good, bad, alone] = [1, 2, 3].map(() => Outbox.newId());
    for (const id of [good, bad]) { box.begin(id, OWNER_HERE); box.add(id, Buffer.from('sound')); box.put({ id, owner: OWNER_HERE, saidAt: 1, seconds: 1 }); }
    fs.writeFileSync(box.card(alone), '{}');
    full(c, 'statSync', (f) => String(f).includes(bad));
    full(c, 'readFileSync', (f) => String(f).includes(bad));
    full(c, 'rmSync', (f) => String(f).includes(alone));
    const { t } = owner();
    assert.deepEqual(t.view().kept.map((k) => [k.id, k.why]).sort(), [[good, null], [bad, 'unknown']].sort());
  });
  test('Linux, where macOS and Windows have a word for the microphone and Electron has none: nothing is asked', async () => {
    const { t } = owner({ platform: 'linux' });
    t.access.mic = () => { throw TypeError('getMediaAccessStatus is not a function'); };
    assert.deepEqual([(await t.look()).mic, t.view().missing], [null, null]);
  });
  test('a press the key program could not take is said, and nothing is recorded', async () => {
    const { w, t } = owner({ says: true });
    await t.turnOn();
    t.heard('missed');
    assert.deepEqual([w.log.at(-1), t.hold.held], ['mark note missed', false]);
    await t.stop();
  });
  test('Escape is taken while the key is held and while an answer sounds, and given back at every other moment', async () => {
    const { w, t } = owner({ says: true });
    await t.turnOn();
    let hushed = 0;
    t.talker.hush = () => hushed++;
    assert.ok(!w.escape);
    t.sounds('waiting');
    assert.equal(w.escape, null, 'it stands still, so Escape belongs to the program in front');
    t.sounds('sounding');
    assert.equal(w.escape, 'sounding');
    w.pressEscape();
    assert.equal(hushed, 1);
    t.heard('down');
    assert.equal(w.escape, 'held');
    w.pressEscape();
    assert.deepEqual([t.hold.held, w.escape], [false, 'sounding']);
    t.sounds('over');
    assert.equal(w.escape, null);
    await t.stop();
  });
  test('Windows begins with Right Ctrl; Linux, or an app without the key program, has none of it', () => {
    assert.equal(owner({ platform: 'win32' }).t.view().key, 'right-ctrl');
    assert.equal(owner({ platform: 'linux' }).t.view().available, false);
    assert.equal(owner({ program: null }).t.view().available, false);
  });
});

describe('the key program', () => {
  const file = (text) => { const f = path.join(dir, 'key.cjs'); fs.writeFileSync(f, text); return f; };
  const run = (text, again) => {
    const heard = [], p = new KeyProgram({ file: file(text), heard: (w) => heard.push(w), denied: () => heard.push('DENIED'), start: (f, a, o) => spawn(process.execPath, [f, ...a], o), again });
    return { heard, p };
  };
  test('its words arrive, and it ends when this app lets it go', async () => {
    const { heard, p } = run(`console.log('ready');console.log('down');console.log('up ' .trim());process.stdin.resume().on('end',()=>process.exit());`);
    p.watch('fn');
    assert.ok(await until(() => heard.length === 2, 5000));
    const child = p.child, over = new Promise((r) => child.once('exit', r));
    p.stop();
    await over;
    assert.deepEqual(heard, ['down', 'up']);
  });
  test('it dies: what was held is lost, and it is started again', async () => {
    const { heard, p } = run(`console.log('ready');console.log('down');`, [5]);
    p.watch('fn');
    assert.ok(await until(() => heard.filter((w) => w === 'down').length >= 2, 8000));
    p.stop();
    assert.deepEqual(heard.slice(0, 3), ['down', 'lost', 'down']);
  });
  test('not allowed: said once, and not started over and over', async () => {
    const { heard, p } = run(`console.log('denied');process.exit(3);`, [5]);
    p.watch('fn');
    assert.ok(await until(() => heard.includes('DENIED'), 5000));
    await sleep(100);
    assert.deepEqual([heard, p.child], [['lost', 'DENIED'], null]);
  });
});
