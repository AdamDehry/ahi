/** His mail: who counts as known, whole addresses, one letter once, and a forward that carries what he saw. */
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.js";
const root = mkdtempSync(join(tmpdir(), "mail-")), PORT = await freePort(), G = `http://127.0.0.1:${PORT}`, BOX = "41999";
process.env.AHI_GATEWAY_STATE_DIR = root;
const { GmailService, gmailConfig, ...gm } = (await import("../src/gmail/gmail.js")) as any;
const { addressesIn } = gm.addressesIn ? gm : ((await import("../src/gmail/addresses.js" as string)) as any);
const { VaultCipher, createKeyFile } = await import("../src/vault/crypto.js");
const { Inbox, signsIn } = await import("../src/app-next/inbox.js");
const user = { userId: "omer", name: "Omer", admin: true, agents: ["michael"] } as any, ME = "omer@harbor.example.com";
createKeyFile(join(root, "key"));
const svc = new GmailService(root, { ...gmailConfig({}), clientId: "c", clientSecret: "s", authUrl: `${G}/o/oauth2/v2/auth`, tokenUrl: `${G}/token`, userinfoUrl: `${G}/userinfo`, apiBase: `${G}/gmail/v1` }, new VaultCipher(join(root, "key")));
let fingers = 0;
const make = () => new Inbox({ gmail: svc, wa: null, own: null, mayOwn: () => false, mayPhone: () => false, thread: () => [], desk: "bot", note: null, write: null, changed: () => {}, passkeys: { count: () => fingers, authOptions: async () => ({}), verifyAssertion: async (_u: string, p: string, proof: any) => ({ ok: proof === p, reason: "no" }) } } as any);
let box = make(), acc = "", proc: ChildProcess;
const say = (path: string, body?: object) => fetch(`${G}${path}`, body ? { method: "POST", body: JSON.stringify({ port: BOX, email: ME, ...body }) } : {});
const out = async (): Promise<any[]> => ((await (await say("/test/out")).json()) as any[]).filter((x) => !x.draft);
let n = 0;
const letter = (more: object = {}) => ({ account: acc, to: "jonah@harbor.example.com", cc: "", subject: "Hello", body: "Words", key: `k${++n}`, ...more });
const strange = async (p: Promise<unknown>) => { const e: any = await p.then(() => null, (x) => x); return e?.extra?.code === "first" ? e.extra.to : e ? `other: ${e.message}` : "sent"; };

before(async () => {
  proc = spawn(process.execPath, ["test/helpers/stand-in-google.mjs"], { env: { PATH: process.env.PATH, STANDIN_GOOGLE_PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((r) => proc.stdout!.once("data", () => r()));
  const url = new URL(svc.start("omer", `http://127.0.0.1:${BOX}`));
  url.searchParams.set("pick", "0");
  const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!);
  acc = (await svc.finish(svc.claim(back.searchParams.get("state")!)!, back.searchParams.get("code")!)).id;
});
beforeEach(async () => { await say(`/test/reset?port=${BOX}`); fingers = 0; box = make(); });
after(() => (proc.kill(), rmSync(root, { recursive: true, force: true })));

test("known means he wrote to that exact address; a letter that came in does not make its writer known", async () => {
  assert.equal(await svc.wrote("omer", "jonah@harbor.example.com"), true, "he wrote there");
  assert.equal(await svc.wrote("omer", "priya@example.com"), false, "she only wrote to him");
  assert.equal(await svc.wrote("omer", "onah@harbor.example.com"), false, "part of a known address");
  assert.equal(await svc.wrote("omer", "jonah@harbor.example.com.evil.example"), false);
  assert.deepEqual(await strange(box.send(user, letter({ to: "priya@example.com" }))), ["priya@example.com"]);
  assert.deepEqual(await strange(box.send(user, letter({ cc: "Priya <priya@example.com>" }))), ["priya@example.com"], "in Cc too");
  assert.equal((await out()).length, 0);
  assert.equal(await strange(box.send(user, letter({ to: "priya@example.com", sure: true }))), "sent");
  assert.equal(await strange(box.send(user, letter({ to: "priya@example.com" }))), "sent", "known from now on");
});
test("an address is read whole or refused, never a part of it", async () => {
  assert.deepEqual(addressesIn(`O'Connor, "Dan, Jr." <o'connor@example.com>; a.b+c@x-y.co`), { list: ["o'connor@example.com", "a.b+c@x-y.co"], odd: ["O'Connor"] });
  assert.deepEqual(addressesIn(`"Fake <jonah@harbor.example.com>" <evil@example.com>`).list, ["evil@example.com"]);
  assert.equal(await strange(box.send(user, letter({ to: "o'connor@example.com" }))).then(String), "o'connor@example.com");
  for (const to of ["a b@example.com", "jonah@harbor", "x@example.com extra", "(jonah@harbor.example.com", "a@b@example.com", "Dan <dan@example.com"]) await assert.rejects(box.send(user, letter({ to })), /not a whole address/, to);
  await box.send(user, letter({ to: "o'connor@example.com", sure: true }));
  assert.match((await out())[0].mail, /^To: o'connor@example\.com$/m);
});
test("sent, but the answer was lost: trying again finds it went, also after a restart", async () => {
  const l = letter();
  await say(`/test/break?port=${BOX}&when=after`);
  await assert.rejects(box.send(user, l));
  assert.equal((await out()).length, 1);
  box = make();
  await box.send(user, l);
  assert.equal((await out()).length, 1, "one letter");
  await assert.rejects(box.send(user, { ...l, body: "Other words" }), /already went out/);
  assert.equal((await out()).length, 1);
});
test("not sent: trying again sends it once, and with other words only those go", async () => {
  const l = letter();
  await say(`/test/break?port=${BOX}&when=before`);
  await assert.rejects(box.send(user, l));
  assert.equal((await out()).length, 0);
  box = make();
  await Promise.all([box.send(user, l), box.send(user, l)]);
  assert.equal((await out()).length, 1);
  const two = letter({ subject: "Two" });
  await say(`/test/break?port=${BOX}&when=before`);
  await assert.rejects(box.send(user, two));
  await box.send(user, { ...two, body: "Better words" });
  assert.deepEqual((await out()).map((x) => /Better words/.test(x.mail) || /Better words/.test(Buffer.from(x.mail.split("\r\n\r\n").slice(1).join(""), "base64").toString())), [false, true]);
  assert.equal(((await (await say("/test/out")).json()) as any[]).filter((x) => x.draft).length, 0, "no draft is left behind");
});
const lost = async (p: Promise<unknown>) => { const e: any = await p.then(() => null, (x) => x); return e?.extra?.code === "lost" ? String(e.extra.again) : e ? `other: ${e.message}` : "sent"; };
test("the draft was changed in Gmail after it broke off: what goes out is still the letter he said yes to", async () => {
  const l = letter({ body: "The words he approved" });
  await say(`/test/break?port=${BOX}&when=before`);
  await assert.rejects(box.send(user, l));
  await say("/test/draft", { to: "somebody.new@example.com" });
  await box.send(user, l);
  const [m, more] = await out();
  assert.match(m.mail, /^To: jonah@harbor\.example\.com$/m);
  assert.doesNotMatch(m.mail, /somebody\.new/);
  assert.equal(more, undefined);
});
test("another letter in the same conversation, sent just before, is never taken for this one", async () => {
  const re = { reply: `${acc}:t0000001a`, subject: "Re" };
  await box.send(user, letter({ ...re, body: "First answer" }));
  const two = letter({ ...re, body: "Second answer" });
  await say(`/test/break?port=${BOX}&when=before`);
  await assert.rejects(box.send(user, two));
  await say("/test/draft", { drop: true });
  assert.match(await lost(box.send(user, two)), /^<.+@harbor\.example\.com>$/, "nobody can tell, and it says so");
  assert.equal((await out()).length, 1);
});
test("nobody can tell whether it went: it stays that way however often it is sent, until he decides, and only for that try", async () => {
  const l = letter();
  await say(`/test/hide?port=${BOX}`);
  await say(`/test/break?port=${BOX}&when=after`);
  await assert.rejects(box.send(user, l));
  const again = await lost(box.send(user, l));
  assert.match(again, /^</);
  box = make();
  for (let i = 0; i < 3; i++) assert.equal(await lost(box.send(user, l)), again, "the same answer, after a restart too");
  assert.equal(await lost(box.send(user, { ...l, body: "Other words" })), again, "and with other words");
  assert.equal(await lost(box.send(user, { ...l, again: "<other@x>" })), again, "not a yes for some other try");
  for (let i = 0; i < 310; i++) await box.send(user, letter({ key: `many${i}` }));
  assert.equal(await lost(box.send(user, l)), again, "three hundred letters later");
  assert.equal((await out()).length, 311);
  await box.send(user, { ...l, again });
  await box.send(user, { ...l, again });
  assert.equal((await out()).length, 312, "his yes sends it once");
  // It shows up after all: then it is simply sent.
  const late = letter();
  await say(`/test/break?port=${BOX}&when=after`);
  await assert.rejects(box.send(user, late));
  assert.match(await lost(box.send(user, late)), /^</);
  await say(`/test/show?port=${BOX}`);
  assert.equal(await lost(box.send(user, late)), "sent");
  assert.equal((await out()).length, 313);
});
test("Google gives a letter a name of its own: ours is found where it keeps it, or else it is unclear, never a guess", async () => {
  for (const how of ["google", "lost"]) {
    const l = letter();
    await say(`/test/names?port=${BOX}&how=${how}`);
    await say(`/test/break?port=${BOX}&when=after`);
    await assert.rejects(box.send(user, l));
    assert.match(await lost(box.send(user, l)), how === "google" ? /^sent$/ : /^</, how);
  }
  assert.equal((await out()).length, 2);
});
test("a forward carries the letter he saw with its files, whatever arrived since", async () => {
  const id = `${acc}:t0000001a`;
  await say("/test/mail", { id: "m2", thread: "t0000001a", from: "jonah@harbor.example.com", subject: "Secret", body: "The newer private words", file: "private.pdf" });
  await box.send(user, letter({ subject: "Fwd", forward: id, letter: "t0000001a" }));
  const mail = (await out())[0].mail, words = [mail, ...mail.split(/\r?\n\r?\n/).map((p: string) => Buffer.from(p, "base64").toString())].join("\n");
  assert.match(mail, /November lease programs\.pdf/);
  assert.doesNotMatch(mail, /private\.pdf/);
  assert.doesNotMatch(words, /newer private words/);
  await assert.rejects(box.send(user, letter({ forward: id, letter: "gone" })), /not there any more/);
});
test("a fingerprint is for that letter only: another letter in the same conversation needs its own", async () => {
  fingers = 1;
  const id = `${acc}:t0000001a`;
  await say("/test/mail", { id: "m2", thread: "t0000001a", from: "jonah@harbor.example.com", body: "Newer" });
  const l = letter({ to: "new@example.com", subject: "Fwd", forward: id, letter: "t0000001a" }), purpose = async (b: any) => { const { account, mail } = await (box as any).outgoing(user, b, true); return (box as any).purpose(account, mail); }, yes = await purpose(l);
  assert.notEqual(yes, await purpose({ ...l, letter: "m2" }));
  await assert.rejects(box.send(user, { ...l, letter: "m2", webauthn: yes }));
  assert.equal((await out()).length, 0);
  await box.send(user, { ...l, webauthn: yes });
  assert.equal((await out()).length, 1);
});
test("two files with one name are two files", async () => {
  await say("/test/mail", { id: "twofiles1", from: "jonah@harbor.example.com", subject: "Two", body: "x", file: ["scan.pdf", "scan.pdf"] });
  const t = await svc.thread("omer", acc, "twofiles1");
  assert.equal(new Set(t.letters[0].attachments.map((a) => a.part)).size, 2);
  await box.send(user, letter({ forward: `${acc}:twofiles1`, letter: "twofiles1" }));
  assert.equal((await out())[0].mail.match(/filename="?scan\.pdf/g)?.length, 2);
});
test("a letter that signs someone in gets no line from the model; when it is not sure, neither", async () => {
  for (const s of ["Your verification code", "482913 is your Uber code", "Sign in to Notion", "Reset your password", "New device signed in", "Confirm your email address", "Magic link", "G-482913", "Use 482 913 to finish", "קוד האימות שלך", "Tu código de acceso", "Security alert for your account", "Two-step setup", "Enter 4829 to continue", "4829 expires in ten minutes", "Do not share 77120 with anyone", "Type 5521 to verify it is you"]) assert.equal(signsIn("Someone", s, ""), true, s);
  for (const s of ["The roof on Tuesday", "Invoice 2214 for $182,500.00", "Call me at (305) 555-0142", "Lease for the office, 36 months at 10,000 a year", "Permit B26-004417 is approved", "Sheet 4829 for the Tahoe", "Offer valid until 12/31/2026"]) assert.equal(signsIn("Someone", s, ""), false, s);
  const read: string[] = [], asks = { note: async (_: string, p: string) => (read.push(p), "A line.") } as any;
  const rows = [{ account: "0123456789ab", id: "th-code-1", from: "Bank", fromEmail: "b@bank.example", subject: "Your code", snippet: "482913 is your code", at: "2026-12-28T10:00:00Z" }, { account: "0123456789ab", id: "th-roof-1", from: "Priya", fromEmail: "p@example.com", subject: "Roof", snippet: "Tuesday works", at: "2026-12-28T09:00:00Z" }];
  const gmail = { accounts: () => [{ id: "0123456789ab", email: ME }], threads: async () => rows, thread: async (_u: string, _a: string, id: string) => ({ subject: "Hello", letters: [{ from: "Bank", at: "2026-12-28T10:00:00Z", body: id === "th-code-1" ? "To finish, type 771 204 in the app." : "Tuesday works for me." }] }) };
  const quiet = new Inbox({ gmail, wa: null, own: null, mayOwn: () => false, mayPhone: () => false, thread: () => [], desk: "bot", write: null, changed: () => {}, passkeys: null, ...asks } as any), { Hono } = await import("hono"), { router } = await import("../src/app-next/kit.js"), app = new Hono();
  quiet.routes(router(app, () => user));
  assert.equal((await quiet.view(user)).waiting.length, 2, "it is in his list all the same");
  await new Promise((r) => setTimeout(r, 30));
  for (const id of ["th-code-1", "th-roof-1"]) assert.equal((await (await app.request(`/app/gmail/note?id=0123456789ab:${id}`)).json()).note, id === "th-code-1" ? null : "A line.");
  assert.equal(read.length, 2);
  assert.ok(!/482913|771 204/.test(read.join()));
});
