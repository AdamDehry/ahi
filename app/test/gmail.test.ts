// Gmail in the app, end to end against the loopback Google stand-in:
// Google sign-in with PKCE and a single-use, user-bound state; the refresh token encrypted at rest; folders,
// search (all accounts / this account / this folder), the reader, and drafts (nothing is sent).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GmailService, GmailError, gmailConfig } from "../src/gmail/gmail.js";
import { VaultCipher, createKeyFile } from "../src/vault/crypto.js";

const PORT = 18000 + Math.floor(Math.random() * 800);
const G = `http://127.0.0.1:${PORT}`;
let proc: ChildProcess;
const dir = mkdtempSync(join(tmpdir(), "gmail-test-"));
const keyPath = join(dir, "vault.key");
createKeyFile(keyPath);
const cfg = { ...gmailConfig({}), clientId: "test-client", clientSecret: "test-secret", authUrl: `${G}/o/oauth2/v2/auth`, tokenUrl: `${G}/token`, userinfoUrl: `${G}/userinfo`, apiBase: `${G}/gmail/v1` };
const svc = new GmailService(dir, cfg, new VaultCipher(keyPath));

before(async () => {
  proc = spawn(process.execPath, ["test/helpers/stand-in-google.mjs"], { env: { PATH: process.env.PATH, STANDIN_GOOGLE_PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((r) => proc.stdout!.once("data", () => r()));
});
after(() => {
  proc.kill();
  rmSync(dir, { recursive: true, force: true });
});

/** The browser's part: Google's page, pick an account, follow the redirect back. */
async function signIn(user: string, pick: number): Promise<{ state: string; code: string }> {
  const url = new URL(svc.start(user, "https://app.example"));
  url.searchParams.set("pick", String(pick));
  const r = await fetch(url, { redirect: "manual" });
  const back = new URL(r.headers.get("location")!);
  assert.equal(back.origin + back.pathname, "https://app.example/app/gmail/oauth/callback");
  return { state: back.searchParams.get("state")!, code: back.searchParams.get("code")! };
}

describe("gmail", () => {
  it("without a Google client it says so instead of starting", () => {
    const bare = new GmailService(dir, { ...cfg, clientId: "", clientSecret: "" }, new VaultCipher(keyPath));
    assert.equal(bare.configured(), false);
    assert.throws(() => bare.start("omer", "https://x"), (e: unknown) => e instanceof GmailError && e.status === 503);
  });

  it("Continue with Google: PKCE S256 + offline access + both scopes; the account lands with its token encrypted", async () => {
    const u = new URL(svc.start("omer", "https://app.example"));
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.equal(u.searchParams.get("access_type"), "offline");
    assert.match(u.searchParams.get("scope")!, /gmail\.readonly.*gmail\.compose/);
    const { state, code } = await signIn("omer", 0);
    const a = await svc.finish(svc.claim(state)!, code);
    assert.equal(a.email, "omer@harbor.example.com");
    const { state: s2, code: c2 } = await signIn("omer", 1);
    await svc.finish(svc.claim(s2)!, c2);
    assert.deepEqual(svc.accounts("omer").map((x) => x.email), ["omer@harbor.example.com", "omer.personal@example.com"]);
    const onDisk = readdirSync(join(dir, "gmail")).map((f) => readFileSync(join(dir, "gmail", f), "utf8")).join("");
    assert.match(onDisk, /aes-256-gcm/);
    assert.doesNotMatch(onDisk, /refresh_token/);
  });

  it("a sign-in state is single-use and names the user who started it", async () => {
    const { state } = await signIn("omer", 0);
    assert.equal(svc.claim(state)?.userId, "omer");
    assert.equal(svc.claim(state), null, "already used");
    assert.equal(svc.claim("never-issued"), null);
  });

  it("folders, unread, and the three search scopes", async () => {
    const [work, home] = svc.accounts("omer").map((a) => a.id);
    const inboxAll = await svc.threads("omer", [work, home], "inbox", "", false);
    assert.deepEqual(inboxAll.map((t) => t.subject), ["November lease offers", "Dinner on Sunday?", "Client portal · ready for your review", "A quick question about pickup", "Your order is on its way"]);
    assert.equal(inboxAll[0].attachments, true);
    assert.equal(inboxAll[0].starred, true);
    assert.equal((await svc.threads("omer", [work, home], "inbox", "", true)).length, 3, "unread only");
    assert.deepEqual((await svc.threads("omer", [work], "sent", "", false)).map((t) => t.subject), ["Re: SUV allocation"]);
    assert.deepEqual((await svc.threads("omer", [work], "spam", "", false)).map((t) => t.subject), ["You won a prize"]);
    // All accounts / all mail: "SUV" finds the sent reply; this folder (inbox) does not.
    assert.equal((await svc.threads("omer", [work, home], "all", "SUV", false)).length, 1);
    assert.equal((await svc.threads("omer", [work], "inbox", "SUV", false)).length, 0);
    assert.equal((await svc.threads("omer", [home], "all", "dinner", false)).length, 1);
    const counts = await svc.counts("omer", work);
    assert.equal(counts.inbox, 2);
    assert.equal(counts.starred, 1);
  });

  it("the reader: the whole letter as plain text, with its attachment listed", async () => {
    const [work] = svc.accounts("omer").map((a) => a.id);
    const t = await svc.thread("omer", work, "t0000001a");
    assert.equal(t.subject, "November lease offers");
    assert.match(t.letters[0].body, /hold the allocation through Friday/);
    assert.deepEqual(t.letters[0].attachments, [{ name: "November lease programs.pdf", size: 248000, id: 'att1', mime: 'application/pdf', part: '1' }]);
    await assert.rejects(svc.thread("omer", work, "../../x"), (e: unknown) => e instanceof GmailError && e.status === 404);
  });

  it("Save draft puts a draft in that account's Gmail; disconnect removes the account here", async () => {
    const [work, home] = svc.accounts("omer").map((a) => a.id);
    const d = await svc.draft("omer", work, { to: "jonah@harbor.example.com\r\nBcc: evil@x", subject: "Re: November", body: "Lead with the GV80." });
    assert.match(d.id, /^r/);
    assert.equal(svc.disconnect("omer", home), true);
    assert.deepEqual(svc.accounts("omer").map((a) => a.id), [work]);
    await assert.rejects(svc.threads("omer", [home], "inbox", "", false), (e: unknown) => e instanceof GmailError && e.status === 404);
  });
});
