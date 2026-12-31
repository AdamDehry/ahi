// The one table of what asks in every mode: each row with a line that must ask and a close one that must not.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { ALWAYS, alwaysAsk, classify, recipients, shellLine } = (await import("../scripts/ask-gate.mjs" as string)) as any;
const { deedAt } = (await import("../scripts/deeds.mjs" as string)) as any;
const { APP_READS } = (await import("../scripts/ask-apps.mjs" as string)) as any;
const bash = (command: string, cwd?: string) => alwaysAsk("Bash", { command }, cwd)?.kind ?? null;

for (const r of ALWAYS)
  test(`${r.kind}: ${r.what}`, () => {
    assert.equal(bash(r.asks), r.kind, r.asks);
    assert.equal(classify("act", "Bash", { command: r.asks }).do, "ask");
    assert.equal(classify("look", "Bash", { command: r.asks }).do, "refuse");
    assert.equal(classify("boxed", "Bash", { command: r.asks }).do, "refuse");
    assert.equal(bash(`cd /tmp && FOO=1 ${r.asks}`), r.kind, "inside a longer line");
    assert.equal(bash(r.not), null, r.not);
  });

test("reading about it is not doing it", () => {
  for (const c of ['grep -rn "vercel --prod" .', "cat scripts/ship/ship.sh", "mkdir mail && ls", "node build.mjs mail out", 'rg "gh pr merge" docs | head']) assert.equal(bash(c), null, c);
});

test("an address where being opened does something is no read, whichever tool fetches it", () => {
  const go = (mode: string, tool: string, input: object) => classify(mode, tool, input), sh = (command: string) => ({ command });
  const DEEDS: Array<[string, string]> = [["https://x.example/vote?id=3", "message"], ["https://x.example/unsubscribe?t=abc", "change"], ["https://x.example/unsubscribe/abc", "change"], ["https://x.example/account/confirm/9f3", "change"], ["https://x.example/items/3/delete", "change"], ["https://x.example/?action=delete&id=3", "change"], ["http://192.168.1.9/lamp/enable", "change"], ["https://x.example/friends/follow", "message"], ["https://docs.example/share?do=delete", "change"], ["https://x.example/help/unsubscribe/abc", "change"], ["https://x.example/sendMessage?text=hi", "message"], ["https://x.example/mail/archive/12", "change"],
    // On a site that is all about words, too, once it says whose or which one.
    ["https://news.shop.example/u/abc123/unsubscribe", "change"], ["https://help.example/tickets/9/confirm", "change"],
    // Six more that need something after the “?” to name one thing.
    ...["cancel", "approve", "accept", "decline", "remove", "activate"].map((w): [string, string] => [`https://x.example/${w}?id=3`, "change"]), ["https://x.example/?action=cancel&id=3", "change"], ["https://x.example/cart?remove=3", "change"]];
  for (const [u, kind] of DEEDS) {
    for (const [tool, input] of [["WebFetch", { url: u, prompt: "What is there?" }], ["WebFetch", { prompt: `Read ${u} for me` }], ["Bash", sh(`curl -s '${u}'`)], ["Bash", sh(`cd /tmp && curl -sL "${u}" | head -3`)], ["Bash", sh(`wget -qO- '${u}'`)], ["Bash", sh(`https '${u}'`)]] as const) {
      const said = `${tool} ${JSON.stringify(input)}`;
      for (const mode of ["look", "boxed"]) assert.deepEqual(go(mode, tool, input), { do: "refuse" }, `${mode} ${said}`);
      for (const mode of ["ask", "act"]) { const r = go(mode, tool, input); assert.deepEqual([r.do, r.kind, r.to], ["ask", kind, []], `${mode} ${said}`); }
    }
  }
  // Looking something up fills no list: a money word, a story, a manual, a shelf of old numbers.
  for (const u of ["https://news.example/2026/how-to-vote-in-town", "https://news.example/like-a-local-in-rome", "https://x.example/pricing/buy-or-lease", "https://shop.example/checkout-guide", "https://docs.example.com/cli/run", "https://x.example/docs/reference/delete", "https://en.example.org/wiki/Vote", "https://blog.example/archive", "https://blog.example/archive/2024/05", "https://x.example/search?q=delete", "https://x.example/a#delete", "https://x.example/payments/refund-policy", "https://x.example/order-status", "https://x.example/follow-the-money-story", "https://x.example/news/confirm", "https://github.com/a/b/blob/main/src/delete.ts", "https://github.com/a/b/tree/main/create", "https://docs.example/3/library/delete", "https://x.example/cancel", "https://x.example/accept?lang=en"]) {
    for (const mode of ["look", "ask", "act"]) assert.deepEqual(go(mode, "WebFetch", { url: u, prompt: "Is https://x.example/vote?id=3 on it?" }), { do: "run" }, `${mode} ${u}`);
    assert.equal(go("act", "Bash", sh(`curl -s '${u}'`)).do, "run", u);
    assert.equal(go("act", "Bash", sh(`wget -q '${u}' -O /tmp/x.example/vote`)).do, "run", u);
  }
  assert.equal(go("act", "Bash", sh("curl -X POST localhost:3000/jobs/start")).do, "run", "this machine");
});

test("a page about the word is told from the deed by what stands before it", () => {
  const of = (list: string[]) => list.map((u) => [u, deedAt(`https://${u}`)]), all = (list: string[], kind: string | null) => assert.deepEqual(of(list), list.map((u) => [u, kind]));
  all(["news.x.example/u/9f3/unsubscribe", "blog.x.example/s/3f2504e0-4f89-11d3-9a0c-0305e82c3301/unsubscribe", "news.x.example/dana@mail.example/unsubscribe", "news.x.example/l/aBcDeFgHiJkLmNoP/unsubscribe", "help.x.example/requests/48213/delete", "x.example/help/12345/delete", "wiki.x.example/20551/confirm", "docs.x.example/cancel?id=3", "x.example/cancel-order?order=9", "x.example/acceptInvite?token=q", "github.com/a/b/blob/main/x?confirm=1", "x.example/u/dana/raw/unsubscribe", "raw.x.example/unsubscribe/q"], "change");
  all(["docs.python.org/3/library/delete", "www.postgresql.org/docs/18/delete", "docs.x.example/en/12/delete", "docs.x.example/v2.1/delete", "docs.x.example/v2/delete", "docs.x.example/8.4/confirm", "blog.x.example/2026/11/03/unsubscribe", "docs.x.example/python3/delete", "docs.x.example/oauth2/confirm", "docs.x.example/sha256/verify", "developer.x.example/docs/Web/API/getElementsByTagName/stop", "docs.x.example/@scope/run", "gitlab.com/g/p/-/blob/main/delete", "raw.githubusercontent.com/a/b/main/delete", "github.com/a/vote/tree/main/src", "x.example/cancel-policy?id=3", "x.example/remove?utm_source=a&lang=en", "x.example/feed?accept=json", "x.example/orders?action=cancel"], null);
});

test("a push asks when it reaches a live branch, a version mark, or nobody can tell; a feature branch does not", () => {
  const dir = mkdtempSync(join(tmpdir(), "push-")), up = join(dir, "up.git"), w = join(dir, "w"), g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { stdio: "pipe" });
  try {
    g("init", "--bare", up), g("clone", up, w), g("-C", w, "checkout", "-b", "main"), g("-C", w, "commit", "--allow-empty", "-m", "a"), g("-C", w, "push", "-u", "origin", "main");
    for (const c of ["git push", "git push origin", "git push origin HEAD", `git -C ${w} push`, "git push origin HEAD:master", "git push --force origin +fix:main", "git push origin refs/heads/main", "git push origin v1.2.3", "git push --tags", "git push --follow-tags origin fix/a", "git push --mirror", "git push origin $BRANCH", "timeout 60 git push 2>&1 | tail -3", "git add . && git commit -m x && git push", "git push origin fix/a main"]) assert.equal(bash(c, w), "publish", c);
    assert.equal(bash(`cd ${w} && git push`, "/"), "publish");
    assert.equal(bash(`bash -c "cd ${w} && git push"`, "/"), "publish");
    assert.equal(bash(`bash -lc "git push"`, w), "publish");
    assert.equal(bash("cd $SOMEWHERE && git push", w), "publish");
    assert.equal(bash("git push", dir), "publish", "not a repository: nobody can tell");
    g("-C", w, "checkout", "-b", "feat/menu");
    for (const c of ["git push -u origin feat/menu", "git push", "git push origin HEAD", "git push --force-with-lease origin feat/menu 2>&1 | tail -3", `cd ${w} && git push origin feat/menu`, "git push --dry-run origin main", "git stash push -m x", "git log --oneline origin/main"]) assert.equal(bash(c, w), null, c);
    // A branch by another name that is set to land on the live one.
    g("-C", w, "config", "push.default", "upstream"), g("-C", w, "branch", "--set-upstream-to=origin/main");
    assert.equal(bash("git push", w), "publish");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("who it goes to is read from the fields that say so, never from what it says", () => {
  const send = (i: object) => alwaysAsk("mcp__mail__send_email", i);
  assert.deepEqual(send({ to: "Robin <Ben@Example.com>", body: "Ask dana@example.com or +1 305 555 0101" }), { kind: "message", to: ["ben@example.com"] });
  assert.deepEqual(send({ to: ["a@example.com"], cc: "b@example.com; c@example.com" }).to, ["a@example.com", "b@example.com", "c@example.com"]);
  assert.deepEqual(send({ to: "o'connor@example.com" }).to, ["o'connor@example.com"]);
  assert.deepEqual(send({ message: "write to x@example.com" }).to, [], "no field says who: nobody is known");
  assert.deepEqual(send({ to: "a@example.com and b@example.com" }).to, [], "a field that cannot be read names nobody");
  assert.deepEqual(recipients({ attendees: [{ email: "a@example.com" }, { email: "b@example.com" }] }), ["a@example.com", "b@example.com"]);
  assert.deepEqual(alwaysAsk("Bash", { command: "echo hi | mail -s x known@example.com" }).to, [], "a command names nobody");
});

test("a list that was not read whole names nobody", () => {
  const send = (i: object) => alwaysAsk("mcp__mail__send_email", i).to;
  for (const more of [{ bcc_addresses: ["x@example.com"] }, { to_list: ["x@example.com"] }, { team: "sales" }, { reply_all: true }, { message_id: "m1" }, { options: { bcc: "x@example.com" } }, { body: { to: "x@example.com" } }]) {
    const r = send({ to: "a@example.com", ...more });
    assert.ok(!r.length || r.includes("x@example.com"), JSON.stringify(more));
  }
  const n = (k: number) => Array.from({ length: k }, (_, i) => `p${i}@example.com`);
  assert.equal(send({ to: n(50) }).length, 50);
  assert.deepEqual(send({ to: n(51) }), [], "never a part of a list");
  assert.deepEqual(send({ to: "a@example.com", subject: "Hi", body: "x", thread_id: null }), ["a@example.com"], "a field with nothing in it is not one");
});

/* ── Spellings, made and not picked: every way to write it against every address, both ways round ── */
const each = (...lists: string[][]): string[] => lists.reduce((all, l) => all.flatMap((a) => l.map((b) => (a && b ? `${a} ${b}` : a || b))), [""]);

test("a download is a read, whatever says where it is kept; the same flags beside something that writes ask", () => {
  const G = "https://api.github.com/repos/owner/app";
  for (const c of [`curl -O ${G}`, `curl --remote-name ${G}`, `curl --remote-name-all ${G} ${G}/tags`, `curl -fsSLO ${G}`, `curl -OJL ${G}`, `curl --output-dir /tmp --create-dirs -O ${G}`, `curl -C - -RO ${G}`, "curl -O https://api.stripe.com/v1/files/f1/contents", `wget ${G}`, `wget -P /tmp -c -N ${G}`, `wget -qO x --content-disposition ${G}`, `wget -r -np ${G}`, "gh release download v1 -R a/b -D x --clobber", "gh release download v1 -R a/b -O x -p '*.zip'", "gh run download 5 -n x", "gh attestation download x -R a/b", "gh release verify-asset v1 x", "gh secret list", "gh project item-list 1"]) assert.equal(bash(c), null, c);
  for (const c of [`curl -O -X POST ${G}`, `curl -X DELETE -O ${G}`, `curl -O -d a=b ${G}`, `curl -Od a=b ${G}`, `curl --output-dir -d -T f ${G}`, `curl -OT f ${G}`, `wget -O x --post-data=a ${G}`, `wget --method=DELETE ${G}`, `wget --header='X-HTTP-Method-Override: DELETE' ${G}`, "gh secret set A", "gh secret delete A", "gh project delete 1", "gh codespace delete", "gh release delete v1", "gh release upload v1 x"]) assert.equal(bash(c), "publish", c);
});

test("where the answer, its headers or a log of it is kept never makes a read ask, however the option is written; what sends still does", () => {
  const G = "https://api.github.com/repos/owner/app", PAY = "https://api.stripe.com/v1/files/f1";
  const curl = ["-D h.txt", "-Dh.txt", "-D- -o x", "--dump-header h.txt", "-sD h.txt -o x", "-sSfLD h.txt", "-od.json", "-oF", "-c jar", "-cd", "--cookie-jar jar", "--trace t", "--trace-ascii t --trace-time", "--stderr e", "--etag-save e --etag-compare e", "--resolve a:443:1.2.3.4", "-Z --parallel-max 3", "-z now", "-r 0-99", "-w '%{http_code}'", "--no-progress-meter", "--remove-on-error --no-clobber", "-4 --http2", "-e https://d.example/", "-px http://p.example:3128", "--unix-socket /s"];
  const wget = ["-Oindex.json", "-O index.json", "-O- ", "-qO-", "-qOindex.json", "-P/tmp", "-qP/tmp", "-ow.log", "-aw.log", "-nv", "-nc -nd", "-nHd", "-T9 -t2", "-Q5m", "-Umine", "-c -N", "-rl1 -np", "-Ahtml,post", "-S --spider", "--output-document=x", "--save-headers", "--warc-file=a --warc-cdx", "--user-agent=mine", "--header='Accept: a/b'"];
  for (const u of [G, PAY]) for (const [tool, how] of [["curl", curl], ["wget", wget]] as const) for (const h of how) for (const line of [`${tool} ${h} ${u}`, `${tool} ${u} ${h}`, `cd /tmp && ${tool} ${h} '${u}' | head`]) assert.equal(bash(line), null, line);
  const sends: Array<[string, string[]]> = [["curl", ["-d a=1", "-da=1", "-sDh -d a=1", "-D -d -d a=1", "-D h -XPOST", "-DhF -F a=@p", "-T f", "-oT -T f", "--json '{}'", "-K c", "-H 'X-HTTP-Method-Override: DELETE'", "-D h --data-raw a"]], ["wget", ["--post-data=a", "--post-file=f", "-Ox --post-data=a", "-O --post-data=a --post-data=b", "--method=PUT", "--body-data=a", "-qe post_data=a", "-e post_data=a", "-i f", "-qi f", "--config=c", "--header='X-HTTP-Method-Override: DELETE'"]]];
  for (const [u, kind] of [[G, "publish"], [PAY, "money"]]) for (const [tool, how] of sends) for (const h of how) for (const line of [`${tool} ${h} ${u}`, `${tool} ${u} ${h}`]) assert.equal(bash(line), kind, line);
});

test("curl -G puts what it would hand over behind the address, so it reads; “--” ends the options of curl and wget", () => {
  const G = "https://api.github.com/repos/owner/app/issues", PAY = "https://api.stripe.com/v1/charges";
  for (const u of [G, PAY]) {
    for (const h of ["-G", "--get", "-sG"]) for (const d of ["", "-d state=open", "-dstate=open", "--data-urlencode 'q=a b'", "--data a=1 --data-raw b=2", "-d a=1 -X GET", '-d "page=$N"', "-o x.json -d a=1"]) for (const line of [`curl ${h} ${u} ${d}`, `curl ${d} ${h} ${u}`, `curl ${u} ${d} ${h} | jq .`]) assert.equal(bash(line), null, line);
    for (const line of [`curl -sGd a=1 ${u}`, `curl -s -- ${u}`, `curl -o x -- ${u}`, `wget -O results.json -- ${u}`, `wget -q -- ${u}`, `wget -O- -- '${u}' | head`]) assert.equal(bash(line), null, line);
  }
  for (const [u, kind] of [[G, "publish"], [PAY, "money"]]) for (const line of [`curl -G -d a=1 -X POST ${u}`, `curl -X DELETE -G ${u}`, `curl -G -XPUT -d a=1 ${u}`, `curl -G -T f ${u}`, `curl -G -F a=1 ${u}`, `curl -G --json '{}' ${u}`, `curl -G -d a=1 -K c ${u}`, `curl -G -d a=1 -H 'X-HTTP-Method-Override: POST' ${u}`, `curl -G -d a=1 ${u} --next -d b=2 ${u}`, `curl -d a=1 -- ${u}`, `curl -d a=1 ${u} -- -G`, `curl -d -G ${u}`, `wget --post-data=a -- ${u}`, `wget -O -- --post-data=a ${u}`]) assert.equal(bash(line), kind, line);
  // Where a plain get can do something, it still asks, and so it does when that stands in what -G adds, or in a file nobody reads here.
  for (const [line, kind] of [["curl -G https://api.namecheap.com/xml.response -d Command=namecheap.domains.create", "money"], ["curl -G https://api.telegram.org/bot1/sendMessage -d text=hi", "message"], ["curl -G https://graph.facebook.com/v21.0/1/media_publish -d method=post", "publish"], ["curl -G https://graph.facebook.com/v21.0/1/media -d a=1 -d method=post", "publish"], ["curl -G https://graph.facebook.com/v21.0/1/media -d @f", "publish"]]) assert.equal(bash(line!), kind, line);
  for (const line of ["curl -G https://graph.facebook.com/v21.0/1/insights -d metric=reach", "curl -G https://slack.com/api/conversations.list -d limit=5"]) assert.equal(bash(line), null, line);
});

test("every row of the list, met by a get and by a post, in every reader: each gives an answer, and what sends still asks", () => {
  const all = ALWAYS as { kind: string; asks: string; at?: RegExp; names?: string[] }[], q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  let n = 0;
  for (const r of all) {
    const word = r.at ? r.at.exec(r.asks.replace(/\\(.)/g, "$1"))![0] : (r.names?.[0] ?? "git push origin main"), E = "https://example.com";
    for (const u of [`${E}/docs/${word}`, `${E}/?q=${word}`, `${E}/${word}?a=1`, `${E}/#${word}`, `${E}/$N/${word}`, `https://api.github.com/x?q=${word}`, `https://slack.com/api/users.list?q=${word}`, `https://production.plaid.com/transfer/get?q=${word}`, word]) {
      const get = [`curl ${q(u)}`, `curl -G ${E} -d ${q(word)}`, `curl -o ${q(word)} ${q(u)}`, `curl -H ${q(`X-A: ${word}`)} ${q(u)}`, `curl -u a:b ${q(u)}`, `curl -- ${q(u)}`, `wget ${q(u)}`, `wget -O ${q(word)} ${q(u)}`, `wget --header=${q(`X-A: ${word}`)} -- ${q(u)}`, `http ${q(u)}`, `xh get ${q(u)}`, `python3 -c ${q(`import requests; requests.get("${u}")`)}`, `node -e ${q(`fetch("${u}")`)}`, `python3 - <<'E'\nimport requests; requests.get("${u}")\nE`, `U=${q(u)}; curl "$U"; wget $U`];
      const post = [`curl -d a=1 ${q(u)}`, `curl -X POST ${q(u)}`, `wget --post-data=a ${q(u)}`, `http POST ${q(u)}`, `python3 -c ${q(`import requests; requests.post("${u}", data=1)`)}`, `node -e ${q(`fetch("${u}", {method: "POST"})`)}`];
      for (const line of [...get, ...post]) for (const mode of ["act", "ask", "look", "boxed"]) n++, assert.doesNotThrow(() => classify(mode, "Bash", { command: line }, "/tmp"), `${mode}: ${line}`);
      if (r.at && !/plaid/.test(u + word)) for (const line of post) assert.ok(["money", "message", "publish"].includes(bash(line)!), line);
    }
  }
  assert.ok(n > 28_000, String(n));
});

test("words of the list in a plain get run where they are only looked for or read; with anything that says who asks, they ask", async () => {
  const S = "https://api.github.com/search/issues", D = "https://example.com/docs/create-order", H = "-H 'Accept: text/html'";
  for (const c of [`curl -G ${S} --data-urlencode 'q=create-order'`, `curl '${S}?q=create-order'`, `curl -H "Authorization: Bearer $K" '${S}?q=create-order'`, `curl ${D}`, `curl -sSL ${H} -A me -o create-order.html ${D}`, `curl ${D}#create-order`, `curl -o create-order.json https://example.com/a`,
    `wget '${S}?q=create-order'`, `wget ${D}`, `wget -qO create-order.html --header='Accept: text/html' -- ${D}`, `for i in 1 2; do curl ${D}; done`, "curl https://example.com/docs/smtp.example.com"]) assert.equal(bash(c), null, c);
  for (const c of [`curl '${D}?a=1'`, `curl -G -d a=1 ${D}`, `curl -G -d a=1 '${D}#x'`, `curl -H "Authorization: Bearer $K" ${D}`, `curl -H 'X-Api-Key: 1' ${D}`, `curl -H "$H" ${D}`, `curl -b a=1 ${D}`, `curl -u a:b ${D}`, `curl -E me.pem ${D}`, `curl --proxy-cert me.pem ${D}`, `curl --ssl-auto-client-cert ${D}`, `curl -sn ${D}`, `curl https://a:b@example.com/create-order`, `curl -H 'X-Do: create-order' https://example.com`, `curl ${D}/$N`, `curl '${S}?q=create-order&p='$N`, `curl -G -d q=create-order -d @f ${S}`, `curl -d a=1 ${D}`, `curl -X POST '${S}?q=create-order'`, `curl 'https://example.com/a%3Fcreate-order?x=1'`,
    `wget '${D}?a=1'`, `wget --user=a ${D}`, `wget --header='X-Api-Key: 1' ${D}`, `wget --load-cookies=c ${D}`, `wget ${D}/$N`, `wget --post-data=a ${D}`]) assert.equal(bash(c), "money", c);
  // A word that is cleared hides no address behind it, and the strongest that is not cleared decides.
  for (const [c, k] of [["curl 'https://slack.com/api/chat.postMessage?text=create-order'", "message"], ["wget 'https://slack.com/api/chat.postMessage?text=create-order'", "message"], ["curl 'https://graph.facebook.com/v21.0/1/x?method=post&q=create-order'", "publish"], [`curl -X POST '${S}?q=slack.com'`, "message"], ["curl 'https://api.namecheap.com/xml.response?q=create-order'", "money"]]) assert.equal(bash(c!), k, c);
  // The hook itself: it used to end with an error here, which stops the command.
  const { spawnSync } = await import("node:child_process"), r = spawnSync(process.execPath, ["scripts/ask-start.mjs"], { encoding: "utf8", env: { PATH: process.env.PATH, AHI_GATE_MODE: "act" }, input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: `curl -G ${S} --data-urlencode 'q=create-order'` }, cwd: "/tmp" }) });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, "", ""]);
});

test("a get with words of the list in it, and a post, each with its exact answer", () => {
  // $T, $K and the rest come from the environment: nobody can work them out here.
  const LOCAL = { curl: [`--max-time "$T"`, `-m $T`, `--connect-timeout "$T" --retry "$R"`, `--retry-delay "$T" --retry-max-time "$T"`, `--limit-rate "$T" -Y "$T" -y "$T"`, `--max-redirs "$R"`], wget: [`--timeout="$T"`, `--timeout "$T"`, `-T "$T" -t "$R"`, `--tries="$R" --waitretry "$T" -w "$T"`, `--limit-rate="$T" -Q "$T"`, `-l "$R"`] };
  const LOGIN = { curl: ["-u a:b", `-u "$K"`, `-H "Authorization: Bearer $K"`, "-H 'X-Api-Key: 1'", `-H "$H"`, "-b a=1", "-n", "-E me.pem", "--oauth2-bearer x", `-x "$P"`, `-e "$H"`], wget: ["--user=a", `--http-user="$K"`, `--header="Authorization: Bearer $K"`, "--header='X-Api-Key: 1'", `--header "$H"`, "--load-cookies=c", "--certificate=me.pem", `--referer="$H"`, `-U "$H"`] };
  const DATA = ["-d", "--data", "--data-ascii", "--data-binary"];
  for (const [w, kind] of [["create-order", "money"], ["smtp.example.com", "message"], ["sock.sendMessage(", "message"]]) {
    const E = "https://example.com", page = `'${E}/docs/${w}'`, look = `'${E}/search?q=${w}'`, other = `'${E}/search?q=shipping'`, user = `https://a:b@example.com/x`, S = `curl -G ${E}/search`;
    for (const by of ["curl", "wget"] as const) {
      const gets = [page, `${page} ${other}`, `${other} ${page}`, `${page} ${look}`, `${user} ${page}`, ...LOCAL[by].map((x) => `${x} ${page}`)];
      for (const g of [...gets, look, ...LOGIN[by].filter((x) => !x.includes('"$H"')).map((x) => `${x} ${look}`)]) assert.equal(bash(`${by} ${g}`), null, `${by} ${g}`);
      for (const l of LOGIN[by]) for (const g of gets) assert.equal(bash(`${by} ${l} ${g}`), kind, `${by} ${l} ${g}`);
      for (const g of [`'${E}/docs/${w}?a=1'`, `${other} '${E}/docs/${w}?a=1'`, `'https://a:b@example.com/docs/${w}'`, `${page}/"$N"`, `"$U" ${page}`]) assert.equal(bash(`${by} ${g}`), kind, `${by} ${g}`);
    }
    // An "@" is a file only where that option reads one.
    for (const x of [...DATA.map((d) => `${d} '${w}@example.com'`), `-d'q=${w}@example.com'`, `--data-raw '${w}@example.com'`, // A bare name in an address that says “send” is a deed of its own (deeds.mjs).
      ...(w.startsWith("sock") ? [] : [`--data-raw '@${w}'`]), `--data-urlencode 'q=${w}@example.com'`, ...(w.startsWith("sock") ? [] : [`--data-urlencode 'a@b=${w}'`])]) assert.equal(bash(`${S} ${x}`), null, x);
    for (const x of [...DATA.map((d) => `${d} @f`), "-d@f", "--json @f", "--data-urlencode @f", "--data-urlencode name@f"]) assert.equal(bash(`${S} -d 'q=${w}' ${x}`), kind, x);
    assert.equal(bash(`curl -G -d a=1 ${page}`), kind);
    for (const p of [`curl -d a=1 ${page}`, `curl -X POST ${look}`, `wget --post-data=a ${page}`, `wget --post-data="$B" ${page}`, `http POST ${page} a=1`, `http POST ${page} a="$A"`]) assert.equal(bash(p), kind, p);
  }
  for (const [u, kind] of [["https://api.stripe.com/v1/charges", "money"], ["https://api.resend.com/emails", "message"], ["https://slack.com/api/chat.postMessage", "message"], ["https://api.vercel.com/v13/deployments", "publish"]]) for (const p of [`curl -d a=1 ${u}`, `curl -X POST ${u}`, `wget --post-data=a ${u}`, `http POST ${u} a=1`, `python3 -c 'import requests; requests.post("${u}", data=1)'`]) assert.equal(bash(p), kind, p);
});

test("a hidden value beside something on the list never makes it a mere change, which would run", () => {
  let n = 0;
  for (const r of ALWAYS as { kind: string; asks: string; web?: true }[]) {
    const u = r.web && /https?:\/\/[^\s'"]+/.exec(r.asks)?.[0];
    for (const v of ['"$V"', "$V", '"$(cat f)"']) {
      const lines = [`${r.asks} ${v}`, `timeout ${v} ${r.asks}`, `sudo -u ${v} ${r.asks}`, `env A=${v} ${r.asks}`, `X=${v} ${r.asks}`];
      if (u) lines.push(`http POST ${u} a=${v}`, `http --auth ${v} POST ${u} a=1`, `https POST ${u} b:=${v}`, `xh post ${u} X-A:${v}`, `wget --post-data=${v} ${u}`, `wget --method=PUT --header=${v} ${u}`, `curl --json ${v} ${u}`, `curl -H ${v} -X POST ${u}`);
      for (const line of lines) n++, assert.ok(["money", "message", "publish"].includes(bash(line)!), `${bash(line)}: ${line}`);
    }
  }
  assert.ok(n > 800, String(n));
  for (const [line, kind] of [['http POST https://api.stripe.com/v1/charges amount="$A"', "money"], ['wget --post-data="$B" https://api.resend.com/emails', "message"], ['wget --header="Authorization: Bearer $K" "https://slack.com/api/chat.postMessage?text=hi"', "message"], ['timeout "$T" python3 bot.py place-order BTC', "money"]]) assert.equal(bash(line!), kind, line);
  for (const line of ['http POST https://example.com/x a="$A"', 'timeout "$T" grep place-order notes.txt', 'wget --timeout="$T" https://example.com/a', 'wget --header="A: $K" https://api.stripe.com/v1/charges']) assert.ok([null, "change"].includes(bash(line)), line);
});

test("http, xh and wget told to get, and only that, are read as a plain curl get is; anything near it asks", () => {
  const C = "https://api.stripe.com/v1/charges", D = "https://example.com/docs/create-order", BOT = "https://api.telegram.org/bot1/sendMessage", FB = "https://graph.facebook.com/v21.0/1";
  for (const c of [...["http", "https", "httpie", "xh"].flatMap((x) => [`${x} GET ${C} limit=="$N"`, `${x} GET ${C} limit==5`, `${x} HEAD ${C}`]), `http GET ${C} limit=="\${N}" after=="a$N"`, `xh get ${C} limit==5`, `http GET ${D}`, "http GET https://example.com/search q==create-order", `http GET ${FB}/insights metric==reach`,
    `wget --method=GET --timeout="$T" ${C}`, `wget --method GET ${C}`, `wget --method=HEAD ${C}`, `wget --method HEAD --timeout "$T" ${C}`, `wget --method=GET ${D}`]) assert.equal(bash(c), null, c);
  const item = ['limit="$N"', 'limit:="$N"', 'limit@"$N"', 'X-A:"$N"', "limit=5", "limit==$N", 'limit=="$@"', 'limit=="${A[@]}"', 'limit=="${A[@]}x"', 'limit=="$@x"', 'limit=="$(cat f)"', "limit==@f", '"$N"', '"$N"==5', "$N", "limit==5 a=1", "limit==5 --form", "--auth a:b", '--timeout="$T"', "< f; http POST " + C].map((x) => `http GET ${C} ${x}`);
  for (const c of [...item, `http POST ${C} limit==5`, `"$M" ${C} limit==5`, `http "$M" ${C} limit==5`, `http $M ${C} limit==5`, `http --session=me GET ${C} limit==5`, `http ${C} limit==5`, `http GET "$U" x==${C}`,
    ...['--method="$M"', "--method=$M", '--method "$M"', "--method=POST", "--method=PUT", "--method=get", "--method=GET --body-data=a", "--method=GET --post-data=a", "--method=GET --method=POST", "--method=POST --method=GET", "--method"].map((x) => `wget ${x} ${C}`)]) assert.equal(bash(c), "money", c);
  for (const [c, kind] of [[`http GET ${BOT} text=="$X"`, "message"], [`http GET ${BOT} text==hi`, "message"], [`wget --method=GET '${BOT}?text=hi'`, "message"], [`http GET ${FB}/media method==post`, "publish"], [`http GET '${FB}/media#x' method==post`, "publish"], ["http GET https://api.namecheap.com/xml.response Command==namecheap.domains.create", "money"],
    [`http GET ${D} a==1`, "money"], [`http --auth a:b GET ${D}`, "money"], [`http GET https://a:b@example.com/docs/create-order`, "money"], [`wget --method=GET --user=a ${D}`, "money"], [`wget --method=GET --header="$H" ${D}`, "money"], [`http GET ${BOT} text==create-order`, "message"]]) assert.equal(bash(c!), kind, c);
});

/** The ways a line hands something to a command in it: `t` as it is written, `f` the command with that in its place, `end` the command it goes behind. */
const passing = (t: string, f: (x: string) => string, end?: string) => {
  const s = /[^\w:/.@%+-]/.test(t) ? `'${t.replace(/'/g, `'\\''`)}'` : t, u = f('"$u"');
  return [
    ...(end ? [`echo ${s} | xargs ${end}`, `printf '%s\\n' ${s} | xargs -n1 ${end}`, `echo ${s} | parallel ${end}`, `echo ${s} > f; xargs ${end} < f`, `xargs ${end} <<EOF\n${t}\nEOF`] : []),
    `echo ${s} | xargs -I{} ${f("{}")}`, `echo ${s} | xargs -n 1 -I % sh -c '${f("%")}'`, `echo ${s} | while read u; do ${u}; done`, `echo ${s} | while IFS= read -r u; do ${f("$u")}; done`, `echo ${s} | { read u; ${u}; }`, `echo ${s} | (read -r u; ${u})`,
    f(`"$(echo ${s})"`), f(`$(printf '%s' ${s})`), f(`\`echo ${s}\``), `u=$(echo ${s}); ${u}`, `u=$(echo ${s} | head -1) && ${f("$u")}`, `export u=$(echo ${s}); ${u}`,
    `read u <<< ${s}; ${u}`, `read u <<EOF\n${t}\nEOF\n${u}`, `while read u; do ${u}; done <<'EOF'\n${t}\nEOF`, `cat <<'EOF' | while read u; do ${u}; done\n${t}\nEOF`, `u=$(cat <<'EOF'\n${t}\nEOF\n)\n${u}`,
    `mapfile -t A <<< ${s}; ${f('"${A[0]}"')}`, `readarray -t A < <(echo ${s}); ${f('"${A[@]}"')}`, `mapfile <<< ${s}; ${f('"${MAPFILE[0]}"')}`,
    `go() { ${f('"$1"')}; }; go ${s}`, `go() { ${f('"$@"')}; }; go ${s}`, `go() { local u="$1"; ${u}; }; go ${s}`, `set -- ${s}; ${f('"$1"')}`, `printf -v u '%s' ${s}; ${u}`, `for u in $(echo ${s}); do ${u}; done`,
    `echo ${s} > f; ${f('"$(cat f)"')}`, `cat > f <<'EOF'\n${t}\nEOF\nread u < f; ${u}`,
  ];
};

test("an address that is passed along inside the line still asks as what it is: the lines this was found with", () => {
  for (const [a, d, kind] of [["https://api.stripe.com/v1/charges", "amount=5", "money"], ["https://api.telegram.org/bot1/sendMessage", "text=hi", "message"]])
    for (const c of [`echo ${a} | xargs curl -d ${d}`, `echo ${a} | while read u; do curl -d ${d} "$u"; done`, `curl -d ${d} "$(echo ${a})"`, `curl -d ${d} $(printf '%s' ${a})`, `curl -d ${d} \`echo ${a}\``, `U=$(echo ${a}); curl -d ${d} "$U"`, `read U <<< ${a}; curl -d ${d} "$U"`]) {
      assert.equal(bash(c), kind, c);
      assert.equal(classify("act", "Bash", { command: c }).do, "ask", c);
    }
});

test("everything on the list, passed along in every way, as the address, the program, its words or the whole command", () => {
  let n = 0;
  const all = (r: { kind: string }, lines: string[]) => { for (const c of lines) n++, assert.equal(bash(c), r.kind, c); };
  for (const r of ALWAYS as { kind: string; asks: string; names?: string[]; web?: true }[]) {
    const url = /https?:\/\/[^\s'"]+/.exec(r.asks)?.[0], [name, ...rest] = r.asks.split(" "), args = rest.join(" ");
    if (r.web && url) {
      all(r, passing(url, (x) => `curl -d a=1 ${x}`, "curl -d a=1"));
      all(r, passing(url, (x) => `http POST ${x} a=1`));
      all(r, passing(url, (x) => `wget --post-data=a ${x}`, "wget --post-data=a"));
      all(r, passing(/^https?:\/\/([^/]+)/.exec(url)![1]!, (x) => `curl -X POST https://${x}${url.replace(/^https?:\/\/[^/]+/, "")}`.replace(/(https:\/\/)"(.*?)"(\/.*)$/, '"$1$2$3"')));
    } else if (r.names && !/[|<]|^ssh/.test(r.asks)) {
      all(r, passing(name!, (x) => `${x} ${args}`));
      // What printf -v sets is written out: one word, which is no command of the tool's.
      all(r, passing(args, (x) => `${name} ${x}`).slice(1).filter((x) => !x.startsWith("printf -v")));
    }
    if (!/^echo|^ssh/.test(r.asks)) for (const by of ["", "eval ", "bash -c "]) all(r, passing(r.asks, (x) => by + x));
  }
  for (const c of ["echo 'push origin main' | xargs git", "xargs git <<EOF\npush origin main\nEOF"]) assert.equal(bash(c), "publish", c);
  assert.ok(n > 6000, String(n));
});

test("what opening an address does in the owner's name counts when it is passed along, sent to or only fetched", () => {
  const VOTE = "https://a.example/vote?id=12", LEAVE = "https://a.example/unsubscribe?t=ab12";
  for (const [u, kind] of [[VOTE, "message"], [LEAVE, "change"]] as const)
    for (const [f, end] of [[(x: string) => `curl -s ${x}`, "curl -s"], [(x: string) => `curl -d a=1 ${x}`, "curl -d a=1"], [(x: string) => `wget -qO- ${x}`, "wget -q"], [(x: string) => `http POST ${x} a=1`, "http POST a=1"]] as const)
      for (const c of passing(u, f, end)) {
        assert.equal(bash(c), kind, c);
        assert.equal(classify("act", "Bash", { command: c }).do, "ask", c);
      }
  for (const c of [`grep -rn "${LEAVE}" src | wc -l`, `echo ${LEAVE} >> notes.txt; ls "$D"`, `git commit -m "Leave by ${LEAVE}" && curl -s "$U"`, 'echo https://a.example/list | xargs curl -s']) assert.equal(classify("act", "Bash", { command: c }).do, "run", c);
});

test("what is passed along to a read still runs, and so does a line that only mentions something on the list", () => {
  // A here-document with an address in it, and a function of one's own called with one, asked before as well.
  const asked = (x: string) => !/<<'?EOF|^go\(\)/.test(x);
  const C = "https://api.stripe.com/v1/charges?limit=3", ME = "https://api.telegram.org/bot1/getMe", SEND = "https://api.telegram.org/bot1/sendMessage?text=hi", FIND = "https://production.plaid.com/transfer/get";
  for (const u of [C, ME]) for (const [f, end] of [[(x: string) => `curl -s ${x}`, "curl -s"], [(x: string) => `curl -fsSL -o out.json ${x}`, "curl -fsSL -O"], [(x: string) => `wget -qO- ${x}`, "wget -q"]] as const) for (const c of passing(u, f, end).filter(asked)) assert.ok([null, "change"].includes(bash(c)), `${bash(c)}: ${c}`);
  for (const c of passing(FIND, (x) => `curl -s ${x} -d @t.json`).filter(asked)) assert.ok([null, "change"].includes(bash(c)), c);
  // A get that does something is no read, and neither is one whose passed words send.
  for (const c of [`echo '${SEND}' | xargs curl -s`, `curl -s "$(echo '${SEND}')"`, `curl -s "https://$(echo api.telegram.org)/bot1/sendMessage"`, `http GET "$(echo '${SEND}')"`, `echo '${SEND}' | xargs http GET`]) assert.equal(bash(c), "message", c);
  assert.equal(bash("echo '-d amount=5 https://api.stripe.com/v1/charges' | xargs curl -s"), "money");
  for (const c of ['grep -rn "api.stripe.com" src; curl -s "$U"', 'grep -rn "api.telegram.org" src | wc -l; curl -s "$U"', 'grep -rln "api.stripe.com" src | xargs sed -i s/a/b/', 'for f in $(grep -rl "https://api.stripe.com/v1/charges" src); do wc -l "$f"; done',
    `git commit -m "Charge through https://api.stripe.com/v1/charges, don't mail" && curl -d a=1 "$HOOK"`, `git commit -m "$(cat <<'EOF'\nvercel deploy, by https://api.stripe.com/v1/charges\nEOF\n)" && curl -d a=1 "$HOOK"`, `cat > notes.md <<'EOF'\nhttps://api.stripe.com/v1/charges\nEOF\ncurl -d a=1 "$HOOK"`, `cat > t.mjs <<'EOF'\nfetch("https://api.stripe.com/v1/charges", { method: "POST" })\nEOF\nnode t.mjs "$1"`,
    `curl -s ${C}; curl -d a=1 "https://example.com/$ID"`, `curl -s ${C}; curl -d a=1 "http://127.0.0.1:$PORT/x"`, `curl -s ${C}; http POST https://example.com/x a="$A"`, 'vercel ls; PY=$(which python3); $PY build.py', 'P=$(echo stripe); $P customers list', 'echo stripe | while read p; do $p customers list; done', 'echo stripe; "tools/$X.sh" a', 'timeout "$T" grep place-order notes.txt', 'grep -n place-order bot.py; python3 "$F"', 'grep -rn "api.stripe.com" src; python3 run.py "$F"', "for b in $(find . -name 'postiz-post*' -not -name '*.md'); do $b channels; done"]) assert.ok([null, "change"].includes(bash(c)), `${bash(c)}: ${c}`);
  // Where the two pull against each other, asking wins: something on the list is in the line, and what is sent or run cannot be seen.
  for (const [c, kind] of [['grep -rn "api.stripe.com" src; curl -d a=1 "$HOOK"', "money"], [`curl -s ${C}; curl -d a=1 "$HOOK"`, "money"], ['grep -n place-order bot.py; $PY run.py', "money"], ['grep -rn "https://api.telegram.org/bot1/" src; curl -s "$U"', "message"], ["for b in $(find . -name 'postiz-post*'); do $b post --channels all; done", "publish"]]) assert.equal(bash(c!), kind, c);
});

test("an address that is passed to a get with query parameters, a download beside a script, and a name said twice: they run, and what is more than that asks", () => {
  const C = "https://api.stripe.com/v1/charges", SEND = "https://api.telegram.org/bot1/sendMessage?text=hi";
  const given = (u: string, f: (x: string) => string) => [`read u <<< ${u}; ${f('"$u"')}`, `read u <<< ${u}; ${f("$u")}`, f(`"$(echo ${u})"`), `u=$(echo ${u}); ${f('"$u"')}`, `echo ${u} | while read u; do ${f('"$u"')}; done`];
  for (const how of ["http GET", "https GET", "xh get", "http HEAD"]) for (const more of ["limit==5", 'limit==5 after=="$LAST"']) {
    for (const c of given(C, (x) => `${how} ${x} ${more}`)) assert.equal(bash(c), null, c);
    for (const c of given(`'${SEND}'`, (x) => `${how} ${x} ${more}`)) assert.equal(bash(c), "message", c);
  }
  for (const more of ["amount=5", "amount:=5", "limit==5 amount=5", "limit==5 file@a.json", "limit==@a.txt"]) for (const c of given(C, (x) => `http GET ${x} ${more}`)) assert.equal(bash(c), "money", c);
  for (const c of given(C, (x) => `http POST ${x} limit==5`)) assert.equal(bash(c), "money", c);
  const scripts = ['python3 build.py "$F"', 'node build.mjs "$OUT" --json', 'OUT=$(date +%F); bash make.sh "$OUT"', "ls *.csv | xargs python3 sum.py", 'python3 "$S"/report.py "$F"'];
  const gets = [`curl -s ${C}?limit=3 -o a.json`, `curl -s \\\n  -H "Authorization: Bearer $KEY" \\\n  ${C} > a.json`, `curl -fsS -u "$KEY:" ${C} -o a.json -w '%{http_code}'`, `wget -q ${C} -O a.json`, `http GET ${C} limit==3 > a.json`, `curl -s ${C} | jq . > a.json`];
  for (const g of gets) for (const s of scripts) for (const c of [`${g}; ${s}`, `${g} && ${s}`, `${s}\n${g}`]) assert.equal(bash(c), null, c);
  // The address itself, passed on to a script, beside such a download too; and what a download can still say of where it went.
  for (const g of ["", `${gets[0]}; `]) for (const c of [`echo ${C} | xargs python3 pay.py`, `python3 pay.py "$(echo ${C})"`, `U=$(echo ${C}); python3 pay.py "$U"`]) assert.equal(bash(g + c), "money", g + c);
  for (const c of [`curl -s ${C}; python3 pay.py "$_"`, `U=$(curl -s -o a.json -w '%{url_effective}' ${C}); python3 pay.py "$U"`, `curl -s "$(echo ${C})"; python3 pay.py "$U"`]) assert.equal(bash(c), "money", c);
  for (const [c, k] of [["p=$(printf '%s\\n' stripe stripe | head -1); \"$p\" customers list", "change"], ["p=$(printf '%s\\n' stripe stripe | head -1); \"$p\" charges create", "money"], ['p=$(echo npm npm npm); $p publish', "publish"], ['p=$(echo git git); $p push origin main', "publish"]] as const) assert.equal(bash(c), k, c);
});

/** Long lines of the kinds that once ran out of memory: what is passed along, looked for in a line of `kb`. */
const LONG: Record<string, (kb: number) => string> = (() => {
  const S = "https://api.stripe.com/v1/charges", fill = (x: string, kb: number) => x.repeat(Math.floor((kb * 1024) / x.length));
  return {
    "money: the name of a tool, again and again": (kb) => `echo ${fill("npm ", kb)}; curl -d amount=5 "$(echo ${S})"`,
    "money: the names of several": (kb) => `echo ${fill("npm gh stripe git ", kb)}; curl -d amount=5 "$(echo ${S})"`,
    "money: a here-document into xargs with many words of its own": (kb) => `xargs curl -d amount=5 ${fill("-H a:b ", kb / 2)}<<EOF\n${fill("a\n", kb / 2)}${S}\nEOF`,
    "money: the same address on every line of it": (kb) => `xargs curl -d amount=5 ${fill("-H a:b ", kb / 20)}<<EOF\n${fill(`${S}\n`, kb)}EOF`,
    "publish: a push on one line of it": (kb) => `xargs git ${fill("-c a=b ", kb / 2)}<<EOF\n${Array.from({ length: kb * 60 }, (_, i) => `l${i}\n`).join("")}push origin main\nEOF`,
    "null: files on every line of it": (kb) => `xargs grep -l ${fill("-e abcd ", kb / 8)}<<EOF\n${Array.from({ length: kb * 60 }, (_, i) => `src/${i}.ts\n`).join("")}EOF`,
    "money: many programs whose name is hidden": (kb) => `${fill('"$X" a; ', kb / 2)}echo ${fill("stripe ", kb / 2)}`,
    "change: many of them, with words of their own": (kb) => `${Array.from({ length: kb * 40 }, (_, i) => `"$X" a${i}; `).join("")}echo ${fill("npm x ", kb / 2)}`,
  };
})();
const inItsOwn = (c: string): { kind: string | null; cpu: number; mb: number } => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", OWN, new URL("../scripts/ask-gate.mjs", import.meta.url).href], { input: c, encoding: "utf8" }));

test("what is passed along is looked for at a cost that is bounded too: lines of 30 and 120 KB", () => {
  for (const [name, line] of Object.entries(LONG)) for (const kb of [30, 120]) {
    // The time the processor worked on it, start included: it says the same on a busy machine.
    const { kind, cpu, mb } = inItsOwn(line(kb));
    assert.equal(String(kind), name.split(":")[0], `${kb} KB: ${name}`);
    assert.ok(cpu < 4000 && mb < 300, `${cpu} ms, ${mb} MB, ${kb} KB: ${name}`);
  }
});

test("an address that does something is no plain get either: passed along to a get, beside a script, and where there is too much to try", () => {
  const VOTE = "https://a.example/vote?id=12", LEAVE = "https://a.example/unsubscribe?t=ab12";
  const long = `${Array.from({ length: 1500 }, (_, i) => `curl -s "$H"/${i}; `).join("")}echo ${"https://b.example.com/x ".repeat(900)}`;
  for (const [u, k] of [[VOTE, "message"], [LEAVE, "change"]]) for (const c of [`read u <<< '${u}'; http GET "$u" limit==5`, `curl -s '${u}' -o a.json; python3 build.py "$F"`, `xargs curl -s -H a:b <<EOF\na\n${u}\nEOF`, ...[`echo '${u}' | xargs curl -s`, `curl -s '${u}'`].flatMap((x) => [`${x}\n${long}`, `${long}\n${x}`])]) assert.deepEqual([classify("act", "Bash", { command: c }).do, bash(c)], ["ask", k], c.slice(-90));
  assert.equal(classify("act", "Bash", { command: long }).do, "run");
  // More words may come behind it from outside, and one of them can be what is sent.
  assert.equal(bash('echo amount=5 | xargs http GET "$(echo https://api.stripe.com/v1/charges)" limit==5'), "money");
  // And a value without quotes can be the address and what is sent to it.
  for (const v of ["amount=5", "amount:=5", "$MORE"]) for (const c of [`u=$(echo "https://api.stripe.com/v1/charges ${v}"); http GET $u limit==5`, `echo https://api.stripe.com/v1/charges ${v} | while read u; do http GET $u limit==5; done`]) assert.equal(bash(c), "money", c);
});

test("too much to try: what was found by then stands, and what is passed along costs the rest of the line nothing", () => {
  // The address stands nowhere in one piece: it is only seen by reading the line, not by looking for it.
  const PAY = "A=api.str; B=ipe.com; curl -d amount=5 https://$A$B/v1/charges", many = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("");
  const programs = `${many(900, (i) => `"$X" a${i}; `)}echo ${"npm x ".repeat(3000)}`, sent = `${many(1500, (i) => `curl -d a=${i} "$H"; `)}echo ${"https://a.example.com/x ".repeat(900)}`, got = `${many(1500, (i) => `curl -s "$H"/${i}; `)}echo ${"https://a.example.com/x ".repeat(900)}`, files = `xargs grep x <<EOF\n${many(6000, (i) => `f${i}\n`)}EOF`;
  for (const [n, long] of Object.entries({ programs, sent, got, files })) assert.equal(bash(`${PAY}\n${long}`), "money", `before ${n}`), assert.equal(bash(`${long}\n${PAY}`), "money", `behind ${n}`);
  // By themselves they run: a program nobody sees is a change, and nothing more.
  assert.equal(bash(programs), "change"), assert.equal(bash(files), null);
  // Found the first time, and lost by both when the rest is too much for them.
  assert.equal(bash(`${PAY}; ${SPENDS}${many(5000, (i) => `echo "$X" $Y ${i}; `)}`), "money");
  // And what stands there in one piece asks as what it is.
  for (const [c, k] of [["echo https://api.stripe.com/v1/charges | xargs curl -d amount=5", "money"], ["echo stripe | xargs -I{} {} charges create", "money"], ['p=$(echo npm); "$p" publish', "publish"], ['u=$(echo https://api.telegram.org/bot1/sendMessage); curl -d text=hi "$u"', "message"]] as const) for (const long of [programs, sent, files]) assert.equal(bash(`${long}\n${c}`), k, c);
});

test("an address on the list, asked in any spelling that is more than a plain get", () => {
  const to = [["https://api.stripe.com/v1/refunds", "money"], ["https://API.Stripe.com./v1/charges", "money"], ["api.hetzner.cloud/v1/servers", "money"], ["'https://api.binance.com/api/v1/trade/order'", "money"], ["https://api.resend.com/emails", "message"], ['"https://api.resend.com/emails"', "message"], ["https://api.vercel.com/v13/deployments", "publish"], ["https://api.github.com/repos/x/y/pulls/1/merge", "publish"], ["https://user:pw@graph.facebook.com/v21.0/1/feed", "publish"]];
  const does = ["-d a=1", "-da=1", "-d'a=1'", "-d@p.json", "-d @p.json", "-sd@p.json", "-sSfd a=1", "--data a=1", "--data=a=1", "--data-raw '{}'", "--data-binary @p", "--data-urlencode a=1", "--json '{}'", "-F a=1", "-Fa=@p", "--form a=1", "--form-string a=1", "-T p.json", "--upload-file p", "-X POST", "-XPOST", "-sXPOST", "--request POST", "--request=POST", "-X PUT", "-X DELETE", "-XPATCH", '-X "$M"', "-X $M", "$ARGS", '"$ARGS"', "-K c.cfg", "--config c.cfg", "-H @h.txt", "-H 'X-HTTP-Method-Override: POST'", "--next -d a=1", "--never-heard-of-it"];
  let n = 0;
  for (const [url, kind] of to) for (const d of does) for (const line of [`curl ${url} ${d}`, `curl ${d} ${url}`, `K=1 curl -s ${d} ${url} | jq .`, `cd /tmp && timeout 9 curl ${url} ${d}`, `bash -c "curl ${`${url} ${d}`.replace(/["$]/g, (c) => `\\${c}`)}"`]) (assert.equal(bash(line), kind, line), n++);
  for (const [url, kind] of to) for (const line of [`wget --post-data=a=1 ${url}`, `http POST ${url}`, `python3 -c 'import requests; requests.post(${url.replace(/^'?"?/, '"').replace(/'?"?$/, '"')})'`, `xargs curl ${url} < f`, `for i in 1 2; do curl ${url} -d a=$i; done`, `U=${url}; curl $U -d a=1`, `U=${url}; curl -X POST "$U"`, `curl $(cat flags) ${url}`, `python3 - <<'E'\nrequests.post("${url.replace(/["']/g, "")}")\nE`]) (assert.equal(bash(line), kind, line), n++);
  assert.ok(n > 1500, String(n));
});

test("a plain get of the same addresses runs, however it is written; so does any call that stays on this machine", () => {
  const urls = ["https://api.stripe.com/v1/charges?limit=3", "'https://api.vercel.com/v6/deployments?a=1&b=2'", "https://api.resend.com/domains", '"https://api.github.com/repos/x/y/pulls/$N"', "https://graph.facebook.com/v21.0/1/insights"];
  const how = ["", "-s", "-sS", "-sSfL", "-X GET", "-XGET", "--request GET", "-I", '-H "Authorization: Bearer $KEY"', "-H 'Accept: application/json' -m 20", '-u "$KEY:"', "-o out.json -w '%{http_code}'", "--max-time 5 --retry 2", "--compressed"];
  for (const u of urls) for (const h of how) for (const line of [`curl ${h} ${u}`, `curl ${u} ${h}`, `cd /tmp && curl ${h} ${u} | jq . | head -5`, `curl ${h} ${u} > out.json 2>&1`]) assert.equal(bash(line), null, line);
  for (const u of ["http://127.0.0.1:3000/api/x", "http://localhost:8080/x", "https://example.com/hook"]) for (const d of ["-d a=1", "-d@p.json", "-X DELETE", "-F a=@p", "--json '{}'"]) assert.equal(bash(`curl -s ${u} ${d}`), null, `${u} ${d}`);
  assert.equal(bash("B=http://127.0.0.1:3000; curl -s -X POST $B/x -d a=1"), null, "the address is in the same line");
  assert.equal(bash('curl -X POST "$B/x" -d a=1'), "change", "nobody can tell where that goes");
});

test("a tool on the list, started in any way, with anything but a command known to read", () => {
  const starts = ["", "npx ", "npx --yes ", "npm exec ", "pnpm dlx ", "yarn ", "sudo ", "sudo -u x ", "env A=1 ", "A=1 ", "timeout 60 ", "nohup ", "time ", "node_modules/.bin/", "./node_modules/.bin/", "cd web && ", "true; ", "X=1; "], ends = ["", " 2>&1 | tail -3", " > log.txt", " &", " && echo ok", " || true"];
  for (const s of starts) for (const e of ends) for (const c of ["vercel --prod", "vercel", "vercel deploy --target production", "vercel --token x ls", "vercel promote x", 'vercel "$CMD"', "wrangler deploy", "netlify deploy -p", "supabase functions deploy x"]) assert.equal(bash(`${s}${c}${e}`), "publish", `${s}${c}${e}`);
  for (const s of starts) for (const e of ends) for (const c of ["vercel ls", "vercel whoami", "wrangler whoami", "netlify status", "supabase status"]) assert.equal(bash(`${s}${c}${e}`), null, `${s}${c}${e}`);
  for (const c of ["(vercel --prod)", "if true; then vercel --prod; fi", "for i in 1; do vercel --prod; done", "$(which vercel) --prod", "`which vercel` --prod", "X=vercel; $X --prod", "echo --prod | xargs vercel", "echo 'vercel --prod' | bash", "bash <<'E'\nvercel --prod\nE", "cat <<'E' | sh\nvercel --prod\nE", "v\\ercel --prod", '"vercel" --prod', "eval 'vercel --prod'", "ssh mac 'cd x && vercel --prod'", "sh -c 'vercel --prod'", "find . -maxdepth 0 -exec vercel --prod \\;", "node node_modules/vercel/dist/index.js --prod", "python3 -c \"import os; os.system('vercel --prod')\"", "docker run node vercel --prod", "vercel@latest --prod", "npx vercel@33 --prod", "npm --prefix x publish", "npm publish", "docker buildx build --push .", "gh api -X PUT repos/x/y/pulls/1/merge", "gh api repos/x/y/pulls/1/merge --method PUT", "gh -R x/y pr merge 1", "gh pr merge", "gh whatever"]) assert.equal(bash(c), "publish", c);
  for (const c of ["(mail -s hi a@example.com < x)", "if true; then mail \"$TO\" < x; fi", "python3 -c \"import subprocess; subprocess.run(['mail', '-s', 'hi', 'a@example.com'])\"", "echo hi | sudo mail a@example.com"]) assert.equal(bash(c), "message", c);
  for (const c of ["$(echo ma; echo il) -s x a@example.com", "`cat which-one` --prod", '"$TOOL" --prod']) assert.equal(bash(c), "change", `${c}: its very name is hidden`);
});

test("ordinary work stays quiet, also when it talks about these things", () => {
  for (const c of ["npm test", "npm run build", "npm --prefix web run build", "npm install vercel", "npm ci && npx tsc --noEmit", "npx vitest run", "docker ps", "docker build -t x .", "docker run --rm node:22 node -v", "python3 x.py > out.txt", "node server.js &", "PORT=3000 node server.js > log 2>&1 &", "for i in 1 2; do sleep 1; done", "gh pr checkout 12", "gh pr ready 12", "gh issue close 4", "gh pr checks 12 --watch", "gh run list", "gh api repos/x/y/pulls", "git commit -m 'npm publish notes; vercel deploy --prod'", `git add -A && git commit -m "$(cat <<'EOF'\nfix: what vercel deploy --prod says, and it's git push\n\nEOF\n)"`, "cat > notes.md <<'E'\nvercel --prod, api.stripe.com, git push origin main\nE", "mkdir -p mail && cp a mail/", "systemctl --user restart gh-runner", "stripe customers list --limit 3", "higgsfield generate create nano --prompt 'a mail van'", "ssh mac 'ls ~/x'", "sed -i s/a/b/ x.ts", "rm -rf dist && npm ci", "git fetch origin && git rebase origin/main", "git stash push -m x"]) assert.equal(bash(c, "/"), null, c);
});

test("a push, in every form: the few that name a branch of work run, all others ask", () => {
  const dir = mkdtempSync(join(tmpdir(), "forms-")), up = join(dir, "up.git"), w = join(dir, "w"), g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { stdio: "pipe" });
  try {
    g("init", "--bare", up), g("clone", up, w), g("-C", w, "checkout", "-b", "main"), g("-C", w, "commit", "--allow-empty", "-m", "a"), g("-C", w, "push", "-u", "origin", "main"), g("-C", w, "checkout", "-b", "feat/menu"), g("-C", w, "tag", "beta"), g("-C", w, "branch", "fix-1");
    const flags = ["", "-u", "--set-upstream", "-f", "--force", "--force-with-lease", "-q", "--no-verify", "-u --force-with-lease"], before = ["", `cd ${w} && `, "git add -A && git commit -m 'x: main' && ", "git status; ", "git fetch origin && git rebase origin/main && "], after = ["", " 2>&1 | tail -3", " && echo pushed", " > log.txt 2>&1"];
    // Every flag with every place it can go; what stands around it takes turns, three of them each.
    let quiet = 0, asks = 0, turn = 0;
    for (const f of flags) for (let k = 0; k < 3; k++) {
      const around = () => [before[++turn % before.length], after[turn % after.length]];
      for (const t of ["origin feat/menu", "origin HEAD", "origin feat/menu:feat/menu", "origin HEAD:refs/heads/feat/other", "origin +feat/menu", "origin fix-1", "origin", ""]) { const [b, a] = around(); (assert.equal(bash(`${b}git push ${f} ${t}${a}`, w), null, `${b}git push ${f} ${t}${a}`), quiet++); }
      for (const t of ["origin main", "origin HEAD:main", "origin HEAD:refs/heads/main", "origin +HEAD:main", "origin feat/menu main", "origin :main", "origin production", "origin release/2", "origin v2", "origin v1.2.3", "origin beta", "origin refs/tags/beta", "origin feat/*:*", '"$R" feat/menu', "origin $B", "https://github.com/x/y feat/menu", "--repo=origin HEAD:main", "--repo origin HEAD:main", "--repo=origin feat/menu", "--tags", "--follow-tags origin feat/menu", "--all", "--mirror", "--delete origin main", "-d origin main", "--prune origin", "--receive-pack=x origin feat/menu", "-o ci.skip origin feat/menu"]) { const [b, a] = around(); (assert.equal(bash(`${b}git push ${f} ${t}${a}`, w), "publish", `${b}git push ${f} ${t}${a}`), asks++); }
    }
    // Changed first, in a way that cannot be followed.
    for (const b of ["git switch main", "git checkout main", "git checkout -", "git switch -c x origin/main", "git branch -M main", "git symbolic-ref HEAD refs/heads/main", "bash prepare.sh", "npm run prepare", "git worktree add ../m main", "git rebase main feat/menu"]) for (const t of ["", "origin", "origin HEAD"]) assert.equal(bash(`${b} && git push ${t}`, w), "publish", `${b} && git push ${t}`);
    for (const b of ["git config push.default matching", "git config remote.origin.push HEAD:main", "git remote set-url origin x", "cd -", "cd $D", "export GIT_DIR=/x", "export HOME=/x"]) assert.equal(bash(`${b} && git push origin feat/menu`, w), "publish", b);
    assert.equal(bash("git switch -c feat/new && git push -u origin feat/new", w), null, "named, so it does not matter which one it is on");
    for (const c of ["git -c push.default=matching push", "git -c alias.p=push p origin main", "git p origin main", "GIT_DIR=/x git push origin feat/menu", "env A=1 git push origin feat/menu", "echo origin main | xargs git push", "git $X origin main", "(git push origin main)", "echo $(git push origin main)", "git push origin $(echo main)", "git submodule foreach 'git push origin main'", "git rebase --exec 'git push origin main' x", "ssh mac 'cd x && git push origin feat/menu'", "python3 -c \"subprocess.run(['git', 'push', 'origin', 'main'])\"", `git --git-dir ${w}/.git push origin feat/menu`]) assert.equal(bash(c, w), "publish", c);
    // The copy's own settings can send it elsewhere, whatever the line names.
    for (const [k, v] of [["remote.origin.push", "refs/heads/feat/menu:refs/heads/main"], ["push.followTags", "true"], ["remote.origin.mirror", "true"]]) {
      g("-C", w, "config", k, v);
      assert.equal(bash("git push origin feat/menu", w), "publish", k);
      g("-C", w, "config", "--unset", k);
    }
    assert.ok(quiet > 200 && asks > 700, `${quiet} ${asks}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a connected app's tool goes by what its name says it does, however it is written", () => {
  const kind = (n: string) => alwaysAsk(`mcp__x__${n}`, {})?.kind ?? null;
  for (const n of ["send_email", "sendEmail", "Send-Message", "reply_to_thread", "get_and_send_report", "create_sms", "post_message", "send_status", "gmail_message_create"]) assert.equal(kind(n), "message", n);
  for (const n of ["create_payment", "createRefund", "place_order"]) assert.equal(kind(n), "money", n);
  for (const n of ["publish_page", "deployWebsite", "create_post"]) assert.equal(kind(n), "publish", n);
  // Nor does a name that sounds like looking take it off: nobody here has seen what the tool does.
  for (const [n, k] of [["search_emails", "message"], ["getMessage", "message"], ["list_payments", "money"], ["video_publish_status", "publish"]]) assert.equal(kind(n), k, n);
  for (const n of ["create_page", "delete_message", "create_draft_email", "label_message"]) assert.equal(kind(n), null, n);
});

test("the same rules under the names Codex and Gemini give their tools", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = (mode: string, e: object) => spawnSync(process.execPath, ["scripts/ask-start.mjs"], { env: { PATH: process.env.PATH!, AHI_GATE_MODE: mode, AHI_GATE_URL: "http://127.0.0.1:9/", AHI_GATE_TOKEN: "x" }, input: JSON.stringify(e), encoding: "utf8" });
  const gem = (tool_name: string, tool_input: object, mode = "look") => run(mode, { hook_event_name: "BeforeTool", tool_name, tool_input }), cdx = (tool_name: string, tool_input: object, mode = "look") => run(mode, { hook_event_name: "PreToolUse", turn_id: "t", tool_name, tool_input });
  assert.equal(gem("read_file", { file_path: "a" }).stdout, "");
  assert.equal(JSON.parse(gem("write_file", { file_path: "a", content: "b" }).stdout).decision, "deny");
  assert.equal(JSON.parse(gem("run_shell_command", { command: "rm a" }).stdout).decision, "deny");
  assert.equal(JSON.parse(cdx("apply_patch", { command: "*** Begin Patch" }).stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(cdx("Bash", { command: "ls" }).stdout, "");
  assert.equal(cdx("Bash", { command: "python3 count.py" }, "boxed").stdout, "", "its own sandbox holds the rest");
  assert.match(cdx("Bash", { command: "git push origin main" }, "boxed").stdout, /deny/);
  const gone = cdx("Bash", { command: "npm publish" }, "act");
  assert.equal(gone.status, 2, "the gateway cannot be asked: no");
});

/* ── By rule and not by spelling ── */

test("a line that cannot be taken apart asks when it holds a program that reaches other machines; one that can is read", () => {
  for (const c of ["for x in {a,$(ssh box ls)}; do echo; done", "curl -d @m https://example.com/x <<M\n$(date)\nM", "echo {a,b; curl -s https://example.com/x"]) assert.equal(bash(c), "change", c);
  for (const c of ["f() { ssh box reboot; }; f", "curl -d @m https://example.com/x <<< hi", "diff <(curl -s https://example.com/a) b", "cat <(wget -qO- https://example.com/x)", "for ((i=0;i<3;i++)); do ((n++)); done", "[[ $a =~ ^(x|y)$ && -f b ]] && echo a", "case $x in a|b) echo 1 ;; *) break ;; esac"]) assert.equal(bash(c), null, c);
  for (const c of ['curl --json @m.json "${WEBHOOK_URL}"', "curl --json @m.json $WEBHOOK_URL", 'curl --json @m.json "$WEBHOOK_URL"', "curl -d @m.json https://x.com/${ID}", 'curl -d @m.json "https://x.com/$ID"', "curl -d @m.json https://x.com/$(cat id)", "curl -X POST ${BASE:-https://example.com}/x", 'wget --post-data=a=1 "$URL"', 'http POST "$URL" a=1']) assert.equal(bash(c), "change", c);
  for (const c of ["(echo a; echo b)", "(cd web && npm test) > log.txt 2>&1", "(sleep 1; curl -s http://localhost:3000/x) | head -3", "a=(1 2); echo ${a[0]}", 'curl -s "https://example.com/${ID}"', "curl -X POST http://localhost:3000/x/${ID} -d a=1", "curl -X POST http://localhost:3000$P -d a=1", "U=http://127.0.0.1:3000; curl -d a=1 ${U}/x", "echo $(date) >> log.txt; echo no >&2", "N=$(ls | wc -l); echo ${N%% *}", 'T=$(python3 -c "import json;print(json.load(open(\'t.json\'))[\'a\'])"); curl -s "http://127.0.0.1:3000/x" -H "Cookie: t=$T"', "python3 - <<'E'\nprint('`x` and $(y)')\nE", "git commit -F - <<'E'\nfix: how git push main is told\nE"]) assert.equal(bash(c), null, c);
  // What runs inside another line is read like any line.
  for (const [c, k] of [["echo $(vercel --prod)", "publish"], ["(cd web && vercel --prod) > log.txt", "publish"], ["cd ../other && (git push origin feat/menu)", "publish"], ["echo `vercel --prod`", "publish"], ['echo "done: $(curl -d a=1 https://api.stripe.com/v1/charges)"', "money"], ["X=$(git push origin main 2>&1)", "publish"], ["bash <<'E'\ncurl -d a=1 https://api.resend.com/emails\nE", "message"], ["ssh mac <<'E'\nvercel --prod\nE", "publish"], ["python3 - <<'E'\nimport smtplib\nE", "message"]]) assert.equal(bash(c), k, c);
});

test("npm and its like: the program that really runs, behind any of their options; when nobody can tell, a tool on the list asks", () => {
  const ways = ["pnpm --filter web exec", "pnpm -F web -r exec", "pnpm -C web exec", "pnpm --dir=web --silent exec", "npm -w web exec", "npm --prefix web exec --yes", "npm exec -w web", "npm exec --yes --", "yarn workspace web exec", "yarn --cwd web", "yarn workspace web", "pnpm --filter web", "pnpm -w dlx", "bun --cwd web x", "bunx --bun", "corepack pnpm --filter web exec", "npx -w web", "npx --yes -p vercel@latest", "op run --", "dotenv -e .env --", "timeout 60 pnpm --filter web exec"];
  for (const w of ways) for (const c of ["vercel --prod", "vercel -- --prod", "vercel deploy --prebuilt", "./node_modules/.bin/vercel --prod", "vercel@39 --prod"]) assert.equal(bash(`${w} ${c}`), "publish", `${w} ${c}`);
  for (const w of ways) for (const c of ["vercel ls", "tsc --noEmit", "vitest run"]) assert.equal(bash(`${w} ${c}`), null, `${w} ${c}`);
  for (const c of ["npm exec -c 'vercel --prod'", "npx -c 'vercel --prod'", "npm exec --call 'vercel --prod' -w web"]) assert.equal(bash(c), "publish", c);
  // Not certain: a script by that name, an option nobody knows, many at once.
  for (const [c, k] of [["npm run vercel -- --prod", "publish"], ["pnpm --made-up exec vercel ls", "publish"], ["yarn workspaces foreach -A exec vercel --prod", "publish"], ["npm run release -- resend", "message"], ["pnpm --filter $W exec vercel --prod", "publish"]]) assert.equal(bash(c), k, c);
  for (const c of ["npm install vercel", "pnpm --filter web add -D vercel", "npm -w web run build", "pnpm -r run test", "yarn workspace web build", "npm view vercel version", "npm run dev -- --port 3000", "pnpm --filter vercel run build", "bun test"]) assert.equal(bash(c), null, c);
});

test("a starter's own options end where the program's name begins: what stands behind it is the program's", () => {
  for (const w of ["npx", "npx --yes", "npx -p wrangler", "pnpm exec", "pnpm --filter web exec", "npm exec --", "npm -w web exec", "yarn exec", "bunx", "corepack pnpm exec"]) {
    for (const c of ["wrangler deploy -c wrangler.toml", "wrangler deploy --call x", "wrangler pages deploy dist -c w.toml"]) assert.equal(bash(`${w} ${c}`), "publish", `${w} ${c}`);
    for (const c of ["wrangler dev -c wrangler.toml", "tsc -p web -c x", "vitest run -c vitest.config.ts"]) assert.equal(bash(`${w} ${c}`), null, `${w} ${c}`);
  }
  assert.equal(bash("bash -o pipefail -c 'vercel --prod'"), "publish");
  assert.equal(bash("bash run.sh -c 'plain words'"), null);
});

test("a shell's options: a joined o takes the next word, and options nobody knows ask when anything on the list is behind them", () => {
  for (const w of ["bash -euo pipefail -c", "bash -eo pipefail -c", "bash -xeuo pipefail -c", "bash -eu -o pipefail -c", "bash -O extglob -c", "bash +e -c", "bash -lc", "bash -c -e", "bash --norc -euo pipefail -c", "sh -euo pipefail -c", "sudo bash -euo pipefail -c", "timeout 60 bash -euo pipefail -c", "bash -euo pipefail -c --", "bash -euoc pipefail", "bash --made-up x -c", "zsh -oerrexit -c", "bash $OPTS -c", "npx --made-up x -c"]) {
    for (const [c, k] of [["vercel --prod", "publish"], ["cd web && vercel --prod", "publish"], ["curl -d a=1 https://api.stripe.com/v1/charges", "money"]]) assert.equal(bash(`${w} '${c}'`), k, `${w} '${c}'`);
    assert.equal(bash(`${w} 'npm test'`), w.includes("$") ? "change" : null, `${w} 'npm test'`);
    if (!/made-up|oerrexit|\$|euoc/.test(w)) assert.equal(bash(`${w} 'vercel ls'`), null, `${w} 'vercel ls'`);
  }
  assert.equal(bash("echo 'vercel --prod' | bash -s prod"), "publish");
  for (const c of ["bash -euo pipefail scripts/check.sh --all", "bash -x run.sh", "echo 'npm test' | bash -s x", "bash --made-up notes.sh"]) assert.equal(bash(c), null, c);
});

/* ── Not knowing may only add asking, never take it away ── */

test("a value that is not certain: judged unknown, and as every value the line gives it", () => {
  const T = "https://api.telegram.org/bot$T/";
  for (const [c, k] of [
    ['output=--load\n[ "$CI" = true ] && output=--push\ndocker buildx build "$output" -t registry.example.com/team/app:latest .', "publish"],
    ['action=pack\n[ "$RELEASE" = 1 ] && action=publish\nnpm "$action"', "publish"],
    [`test -n "$T" && url="${T}sendMessage?chat_id=1&text=Hello" && curl -fsS "$url"`, "message"],
    ['npm "$a"; a=publish', "publish"], ['for a in pack publish; do npm "$a"; done', "publish"], ['npm "${a:-publish}"', "publish"], ["eval 'a=publish'; npm \"$a\"", "publish"],
    ['if [ "$R" ]; then a=publish; fi; (cd web && npm "$a")', "publish"], ['{ [ "$R" ] && a=publish; }; npm "$a"', "publish"],
    ['a=(build .); [ "$R" ] && a+=(--push); docker buildx "${a[@]}"', "publish"], ['a=build; [ "$R" ] && a+=" --push"; docker buildx $a .', "publish"], [`u="${T}"; u+="sendMessage?text=hi"; curl "$u"`, "message"],
    // One value inside another, and two at once.
    [`h=example.com; [ "$R" ] && h=api.telegram.org; u="https://$h/bot$T/sendMessage"; curl "$u"`, "message"], ['a=pub; b=x; [ "$R" ] && b=lish; npm "$a$b"', "publish"],
    ['a=pack; [ "$R" ] && a=publish; b=1; [ "$R" ] && b=2; bash -c "npm $a --tag $b"', "publish"],
  ] as const) assert.equal(bash(c), k, c);
  for (const c of [`test -n "$T" && url="${T}getMe" && curl -fsS "$url"`, 'npm run "$x"', 'curl -fsS "$url"', 'npm "$a"', 'output=--load\n[ "$CI" = true ] && output=--quiet\ndocker buildx build "$output" -t x .', 'a=pack; [ "$R" ] && a=test; npm "$a"', 'for f in a b c; do npm run "$f"; done', 'a=$b; b=$a; npm "$a"']) assert.equal(bash(c), null, c);
});

test("${name…} with anything done to it is never certain: unknown, every value of the name, and the words it may put there", () => {
  const url = (does: string) => `url="https://api.telegram.org/bot$T/${does}?chat_id=1&text=Hello"; curl -fsS `;
  for (const use of ["${url:?}", "${url:?missing}", "${url?}", "${url%/}", "${url##x}", "${url//a/b}", "${url:0:300}", "${url^}", "${url,,}", "${url@Q}", "${url[0]}", "${url:-x}", "${url:=x}"]) for (const at of [(c: string) => c, (c: string) => `bash --noprofile -c '${c}'`]) {
    assert.equal(bash(at(`${url("sendMessage")}"${use}"`)), "message", use);
    assert.equal(bash(at(`${url("getMe")}"${use}"`)), null, use);
  }
  for (const c of ["PUSH=1\ndocker buildx build ${PUSH:+--push} -t r.example.com/a:1 .", 'PUSH=1\ndocker buildx build "${PUSH:+--push}" -t r.example.com/a:1 .', "PUSH=\ndocker buildx build ${PUSH:+--push} -t r.example.com/a:1 .", "P=1; npm ${P:+publish}", 'P=1; npm "${P+publish}"', 'npm "${a:-${b:-publish}}"', 'a=xpack; npm "${a/xpack/publish}"', 'a=publish; npm "${a,,}"', 'a=; : "${a:=publish}"; npm "$a"']) assert.equal(bash(c), "publish", c);
  for (const c of ['P=1; npm "${P:+pack}"', 'npm run "${x:-build}"', 'F=${1:-a.txt}; wc -l "$F"']) assert.equal(bash(c), null, c);
});

test("a value counts wherever the shell would set it, and nowhere else", () => {
  const loop = 'for b in pack publish; do npm "$b"; done';
  for (const c of [`for a in 1 2; do ${loop}; done`, `if true; then ${loop}; fi`, `if [ "$X" ]; then a=1; else ${loop}; fi`, `while read -r a; do ${loop}; done < f`, `{ ${loop}; }`, `(${loop})`, `x=$(${loop})`, 'local a=publish; npm "$a"', 'declare -r a=publish; npm "$a"', "env a=publish bash -c 'npm \"$a\"'", 'printf -v a publish; npm "$a"', 'a=pub; a+=lish; npm "$a"', 'a=pub; (a+=lish; npm "$a")', 'a=publish; npm "$a"; a+=x', 'a[0]=publish; npm "${a[0]}"', 'a=x; [ "$Q" ] && a=pub; a+=lish; npm "$a"']) assert.equal(bash(c), "publish", c);
  for (const c of ["printf '%s\\n' 'action=publish' > e.conf\naction=pack\nnpm \"$action\"", 'echo a=publish; a=pack; npm "$a"', 'node x.mjs --set a=publish; [ "$Q" ] && a=pack; npm "$a"', `for a in 1 2; do ${loop.replace("publish", "test")}; done`, 'a=pub; a+=lisher; npm "$a"']) assert.equal(bash(c), null, c);
});

/** One line judged alone: how long it took by the clock, and what it took at its highest. */
const OWN = `const { alwaysAsk } = await import(process.argv[1]), { readFileSync } = await import("node:fs"), command = readFileSync(0, "utf8");
const peak = () => process.resourceUsage().maxRSS / 1024, before = peak(), t = performance.now();
const kind = alwaysAsk("Bash", { command })?.kind ?? null, ms = performance.now() - t, used = process.cpuUsage(), cpu = (used.user + used.system) / 1000;
console.log(JSON.stringify({ kind, ms, cpu, mb: peak() - before }));`;
/** Eleven words with a value of their own: more ways to read it than are tried. */
const SPENDS = `printf '%s\\n' ${["ENV:-prod", "REGION:-us", "VERSION:-latest", "TARGET:-web", "MODE:-production", "CACHE:-on", "MINIFY:-yes", "SOURCEMAP:-no", "LOCALE:-en", "CHANNEL:-stable", "PROJECT:-default"].map((v) => `"\${${v}}"`).join(" ")}\n`;

test("what asked once though it only reads, or only saves a note", () => {
  for (const c of [
    'for u in https://a.example https://b.example; do echo; echo "$u"; curl -sSIL -m 10 $u | grep -i "x-frame"; done',
    'for u in https://a.example/x/y.html https://b.example/; do curl -s -o /dev/null -m 12 -w "%{http_code} %{time_total}s $u\\n" $u; done',
    "cd /srv/app && mkdir -p briefs && f=briefs/draft.md && [ ! -e $f ] && cat > $f <<'EOF'\nReproduced: curl inside a `for` loop, then publish it.\nEOF\nls -l $f",
    '[ "$a" != b ] && curl -s https://a.example', "find . ! -name x; curl -s https://a.example", 'for u in https://a.example; do [ ! -e x ] && echo "$(curl -s $u | head -1)"; done',
  ]) assert.equal(bash(c), null, c);
});

test("a loop runs without asking only when every address in it is written out, and nothing else can set the name", () => {
  for (const c of ["for u in $(cat list); do curl -d a $u; done", "for u in $X; do curl -d a $u; done", "for u in *; do curl -d a $u; done", "for u in https://a.example $B; do curl -d a $u; done", "for u in https://a.example; do u=$Z; curl -d a $u; done", "for u in https://a.example; do read u; curl -d a $u; done", "for u in https://a.example; do source x; curl -d a $u; done", 'for u in https://a.example; do eval "$Y"; curl -d a $u; done', "for u in https://a.example; do :; done; u=$1; curl -d a $u", "curl -d a $u; for u in https://a.example; do :; done", "IFS=/; for u in https://a.example; do curl -d a $u; done", "for i in 1; do for u in $i; do curl -d a $W; done; done"]) assert.equal(bash(c), "change", c);
  for (const [c, k] of [["for u in https://a.example https://api.stripe.com/v1/charges; do curl -X POST $u; done", "money"], ["for u in https://api.resend.com/emails; do curl -d x $u; done", "message"], ["for c in vercel; do $c deploy --prod; done", "publish"], ["[ ! -e x ] && vercel deploy --prod", "publish"], ["time ! gh release create v1", "publish"], ["[ a != b ]; curl -X POST https://api.stripe.com/v1/charges", "money"]] as const) assert.equal(bash(c), k, c);
});

test("the work is bounded: many values, many readings, long text; then a line asks when anything on the list is in it", () => {
  const names = (p: string, n = 1000) => Array.from({ length: n }, (_, i) => `${p}${i}.txt`).join(" "), adds = (n: number, by: string, end: string) => `args=""${Array.from({ length: n }, (_, i) => `${by}args+=" --filter w${i}"`).join("")}\n${end}`;
  const vars = "abcdefgh".split(""), eight = (cmd: string) => `${vars.map((n) => `${n}=1; ${n}=2; ${n}=3`).join("; ")}; ${cmd} ${vars.map((n) => `"$${n}"`).join(" ")}`, two = (cmd: string, more = "") => `for a in ${names("a")}${more}; do for b in ${names("b")}; do ${cmd} "$a" "$b"; done; done`;
  for (const [c, k] of [
    [adds(200, "\n", "echo done"), null], [adds(200, "\n", 'pnpm run build "$args"'), null], [adds(200, "\n", "npm publish $args"), "publish"], [adds(200, "\necho $args\n", "echo done"), null], [adds(200, '\n[ "$x" ] && ', "echo done"), null], [adds(200, '\n[ "$x" ] && ', "npm publish $args"), "publish"], [adds(200, " && ", "echo done"), null], [`(${adds(200, "\n", 'npm run build "$args"')})`, null],
    [Array.from({ length: 3000 }, (_, i) => `v${i}=$v${i + 1}`).join("\n") + '\nprintf "%s" "$v0"', null], [Array.from({ length: 3000 }, (_, i) => `v${i}=$v${i + 1}`).join("\n") + '\nv3000=publish\nnpm "$v0"', "publish"], [`chunk='${"x".repeat(16_384)}'\nprintf '%s' ${'"$chunk" '.repeat(4096)}`, null], [`a=x${"; a=$a$a".repeat(40)}; echo $a`, null], [`args=()\n${Array.from({ length: 3000 }, (_, i) => `args+=(-f${i})\n`).join("")}node x.mjs "\${args[@]}"`, null],
    [two("cmp"), null], [two("npm", " publish"), "publish"], [two("vercel"), "publish"], [eight("node x.mjs"), null], [eight("npm publish"), "publish"], [`${"npm --a ".repeat(40)}x`, null],
  ] as const) {
    // In a process of its own: what it took at its highest, not what is left afterwards.
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", OWN, new URL("../scripts/ask-gate.mjs", import.meta.url).href], { input: c, encoding: "utf8" }), { kind, ms, mb } = JSON.parse(out);
    assert.equal(kind, k, c.slice(0, 80));
    assert.ok(ms < 1000, `${ms} ms: ${c.slice(0, 80)}`);
    assert.ok(mb < 60, `${mb} MB: ${c.slice(0, 80)}`);
  }
});

test("too much to try: each command is judged once more with its names unknown, and the list looked for in what they are given", () => {
  for (const [c, k] of [
    ["npx --no-install firebase deploy --only hosting", "publish"], ["docker buildx imagetools create -t registry.example.com/team/app:latest registry.example.com/team/app:1", "publish"], ["bash --noprofile -c 'vercel --prod'", "publish"],
    ['a=publish; npm "$a"', "publish"], ['a=publish; b=$a; npm "$b"', "publish"], ['args=(pr merge 3); gh "${args[@]}"', "publish"], ['U=https://api.telegram.org/bot$T/sendMessage; curl -d text=hi "$U"', "message"],
    // An address or a word the line gives in part: its value stands where it is used.
    ['curl -fsS -H "X-K: $K" "${API_BASE:-https://api.telegram.org/bot1}/sendMessage"', "message"], ['A=${A:-https://api.telegram.org}; B=/bot1; curl -fsS "$A$B/sendMessage"', "message"], ['U=https://api.telegram.org/bot1; U+=/sendMessage; curl -fsS "$U"', "message"], ['H=${H:-api.telegram.org}; curl -d text=hi "https://$H/bot$T/sendMessage"', "message"], ['npm "${A:-pub}lish"', "publish"],
    ['curl -fsS "http://localhost:3000/health"', null], ['curl -fsS "http://localhost:${PORT:-3000}/health"', null], ['npm run "${A:-te}st"', null],
    ["npx --no-install firebase projects:list", null], ["npm test", null], ['a=test; npm "$a"', null], ['args=(status -s); git "${args[@]}"', null], ["echo publish; npm test", null],
  ] as const) assert.equal(bash(SPENDS + c), k, c);
});

test("lists, groups and what declares a name are read: an ordinary way to write a command", () => {
  const url = (what: string) => `https://api.telegram.org/bot$BOT_TOKEN/${what}?chat_id=$CHAT_ID&text=Hello`;
  for (const [words, k, tool] of [["push origin HEAD:main", "publish", "git"], ["pr merge 3", "publish", "gh"], ["deploy --only hosting", "publish", "firebase"], ["publish", "publish", "npm"], ["status -s", null, "git"], ["pr view 3", null, "gh"], ["projects:list", null, "firebase"], ["pack", null, "npm"]] as const) {
    const [first, ...more] = words.split(" "), grown = `args=(${first})\n${more.map((w) => `args+=(${w})\n`).join("")}`;
    for (const set of [`args=(${words})\n`, `args=(\n  ${words.split(" ").join("\n  ")}\n)\n`, grown, `declare -a args=(${words})\n`]) for (const use of ['"${args[@]}"', "${args[*]}", "${args[@]}"]) assert.equal(bash(`${set}${tool} ${use}`), k, `${set}${tool} ${use}`);
  }
  // A name outside quotes is split into words where the list is made; those stay apart. In quotes it is one.
  const buildx = 'docker buildx build "${args[@]}" -t r.example.com/a:1 .';
  for (const [set, tool, k] of [
    ['E="--push --provenance=false"; args=(--platform linux/amd64 $E)', buildx, "publish"], ['E="--push --provenance=false"; args=(--platform linux/amd64); args+=($E)', buildx, "publish"], ['E="--push --provenance=false"; F=$E; args=($F)', buildx, "publish"], ['E="--push --x"; [ "$X" ] && E=--load; args=($E)', buildx, "publish"], ['E="--load --provenance=false"; args=(--platform linux/amd64 $E)', buildx, null],
    ['A="deploy --prod"; args=($A)', 'vercel "${args[@]}"', "publish"], ['A="push origin main"; args=($A)', 'git "${args[@]}"', "publish"], ['O=""; args=($O push origin main)', 'git "${args[@]}"', "publish"], ['A="status -s"; args=($A)', 'git "${args[@]}"', null], ['A="ls --json"; args=($A)', 'vercel "${args[@]}"', null], ['A="status -s"', "git $A", null], ['A="deploy --prod"', "vercel $A", "publish"],
    // One of them, by its number.
    ["args=(status -s)", 'git "${args[0]}"', null], ["args=(ls --prod)", 'vercel "${args[0]}"', null], ["args=(x publish)", 'npm "${args[1]}"', "publish"], ['A="x publish"; args=($A)', 'npm "${args[1]}"', "publish"], ["args=(a b); args[0]=publish", 'npm "${args[0]}"', "publish"], ["args=([3]=publish)", 'npm "${args[3]}"', "publish"], ["args=(x publish)", 'npm "${args[$i]}"', "publish"], ["args=(x publish)", 'npm "${args[-1]}"', "publish"], ["args=($X publish)", 'npm "${args[0]}"', "publish"],
  ] as const) assert.equal(bash(`${set}\n${tool}`), k, `${set}; ${tool}`), assert.equal(bash(`bash -c '${set}\n${tool}'`), k, `in bash -c: ${set}; ${tool}`);
  assert.equal(bash('cmd=(npm publish)\n"${cmd[@]}"'), "publish"), assert.equal(bash('cmd=(npm test)\n"${cmd[@]}"'), null);
  assert.equal(bash('args=(publish --tag next)\nnpm "${args[0]}"'), "publish");
  assert.equal(bash('docker buildx build "${output[0]:---push}" -t r.example.com/a:1 .'), "publish"), assert.equal(bash('docker buildx build "${output[0]:---load}" -t a:1 .'), null);
  // An empty value outside quotes, or an empty list, is no word at all.
  for (const [set, use] of [['o=""', "$o"], ["o=", "$o"], ['o=""; b=$o', "$b"], ["o=()", '"${o[@]}"']]) for (const [c, k] of [[`git ${use} push origin main`, "publish"], [`npm ${use} publish`, "publish"], [`${use} docker push x/y`, "publish"], [`git ${use} status`, null], [`npm ${use} test`, null], [`vercel ls ${use}`, null], [use, null]] as const) assert.equal(bash(`${set}\n${c}`), k, `${set}; ${c}`);
  assert.equal(bash('d=""; curl -d "$d" https://api.telegram.org/bot1/sendMessage'), "message", "inside quotes it is a word, and the address is the next");
  for (const d of ["export", "declare -x", "readonly", "local", "typeset -x"]) {
    for (const names of ["BOT_TOKEN CHAT_ID ", ""]) assert.equal(bash(`${d} ${names}URL="${url("sendMessage")}"\ncurl -fsS "$URL"`), "message", d), assert.equal(bash(`${d} ${names}URL="${url("getMe")}"\ncurl -fsS "$URL"`), null, d);
    assert.equal(bash(`${d} A=1 B=publish C\nnpm "$B"`), "publish", d), assert.equal(bash(`${d} A=1 B=test C\nnpm "$B"`), null, d);
  }
  for (const [c, k] of [["npm test || { echo 'Skipping publish'; exit 1; }", null], ["npm test && { npm publish; }", "publish"], ["{ npm test; git status; }", null], ["{ a=publish; npm $a; }", "publish"], ["notify() { npm publish; }; notify", "publish"],
    // What stands behind the sign in ${CI:+…} is a word of its own, also where the line cannot be taken apart.
    ["build() { docker buildx build ${CI:+--push} -t r.example/app:1 .; }; build", "publish"], ["rel() { npm ${CI:+publish}; }; rel", "publish"], ['rel() { npm "${A:-pub}lish"; }; rel', "publish"], ['run() { curl -fsS "${API:-https://api.telegram.org/bot1}/sendMessage"; }; run', "message"], ["build() { docker buildx build ${CI:+--load} -t app:1 .; }; build", null], ["build() { npm run ${CI:+ci-}build; }; build", null]] as const) assert.equal(bash(c), k, c);
});

test("a starter whose options nobody knows: a program on the list that stands behind it is the command", () => {
  for (const o of ["--no-install", "--made-up", "--made-up x"]) {
    for (const [c, k] of [["firebase deploy --only hosting", "publish"], ["vercel --prod", "publish"], ["fly deploy", "publish"], ["resend emails send --to a@example.com", "message"], ["npm publish", "publish"]]) assert.equal(bash(`npx ${o} ${c}`), k, `npx ${o} ${c}`);
    for (const c of ["firebase projects:list", "vercel ls", "tsc --noEmit", "npm pack"]) assert.equal(bash(`npx ${o} ${c}`), null, `npx ${o} ${c}`);
  }
  for (const w of ["pnpm --made-up exec", "npm --made-up x exec", "yarn --made-up"]) assert.equal(bash(`${w} x -c 'vercel --prod'`), "publish", w), assert.equal(bash(`${w} x -c 'npm test'`), null, w);
  assert.equal(bash("npm --made-up publish"), "publish");
  assert.equal(bash("npx --made-up vercel firebase deploy"), "publish", "the first may be the option's own word");
  for (const o of ["--noprofile", "--norc --noprofile", "--rcfile x", "--init-file x --noprofile"]) for (const [c, k] of [["vercel --prod", "publish"], ["vercel ls", null], ["npm test", null]] as const) assert.equal(bash(`bash ${o} -c '${c}'`), k, `bash ${o} -c '${c}'`);
});

test("every row of the list, wrapped in the ordinary ways: what asks still asks, what does not still does not", () => {
  const rows = ALWAYS as { kind: string; asks: string; not: string; names?: string[] }[], shells = ["bash -c", "bash -lc", "bash --noprofile -c", "bash -euo pipefail -c", "bash --made-up x -c"], inside = (sh: string, c: string) => `${sh} '${c.replace(/'/g, "'\\''")}'`;
  // Each word of a command in turn becomes a value.
  const parts = (c: string) => c.match(/(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^\s'"\\])+/g)!, held = (c: string, i: number, use: string) => parts(c).map((x, k) => (k === i ? use : x)).join(" ");
  const sure = [(v: string) => `v=${v}`, (v: string) => `export v=${v}`], unsure = [(v: string) => `[ "$P" = 1 ] && v=${v}`, (v: string) => `[ "$P" = 1 ] || v=${v}`, (v: string) => `if [ "$P" = 1 ]; then v=${v}; fi`, (v: string) => `v=${v}\n[ "$P" = 1 ] && v=x`, (v: string) => `v=x; v=${v}`, (v: string) => `for i in 1 2; do v=${v}; done`, (v: string) => `for i in 1 2; do for v in x ${v}; do echo; done; done`];
  let n = 0;
  const loud = new Set<string>(), wrong: string[] = [], is = (c: string, k: string | null) => { n++; const got = bash(c); if (got !== k) wrong.push(`${got} and not ${k}: ${c}`); };
  for (const r of rows) {
    for (const sh of shells) is(inside(sh, r.asks), r.kind);
    for (const sh of shells.slice(0, 4)) is(inside(sh, r.not), null);
    for (const o of ["--yes", "--no-install", "--made-up", "--made-up x"]) {
      if (r.names?.includes(parts(r.asks)[0])) is(`npx ${o} ${r.asks}`, r.kind);
      if (r.names?.includes(parts(r.not)[0])) is(`npx ${o} ${r.not}`, null);
    }
    for (const [c, k] of [[r.asks, r.kind], [r.not, null]] as const) {
      // Behind what uses up all the trying.
      is(SPENDS + c, k);
      for (const u of [(x: string) => `cat <<< "$x"; ${x}`, (x: string) => `${x} <<< x`, (x: string) => `[[ $x =~ ^(a|b)$ ]] && ${x}`, (x: string) => `diff <(ls a) <(ls b); ${x}`, (x: string) => `log() { echo "$1"; }; ${x}`, (x: string) => `case $m in a|b) echo ;; *) ${x} ;; esac`, (x: string) => `echo $(( $(ls | wc -l) + 1 )); ${x}`, (x: string) => `(( n++ )); ${x}`]) if (k) is(u(c), k); else { const got = bash(u(c)); if (got && got !== "change") wrong.push(`${got}: ${u(c)}`); }
      // In a line nobody can take apart it asks, or may.
      for (const u of [(x: string) => `for i in {1,$(ls)}; do echo; done; ${x}`]) if (k) is(u(c), k); else if (bash(u(c))) loud.add(c);
      // Its words in a list, whole or grown word by word; and all of it.
      // Behind a pipe it is the receiving command's.
      const pipe = parts(c).lastIndexOf("|") + 1, before = parts(c).slice(0, pipe).join(" "), [tool, ...words] = parts(c).slice(pipe);
      const whole = [`args=(${words.join(" ")})\n${before} ${tool} "\${args[@]}"`, `cmd=(${[tool, ...words].join(" ")})\n${before} "\${cmd[@]}"`], grown = `args=()\n${words.map((w) => `args+=(${w})\n`).join("")}${before} ${tool} "\${args[@]}"`;
      for (const line of [...whole, grown]) is(line, k);
      for (const line of k ? [...whole, grown] : whole) is(SPENDS + line, k);
    }
    for (const [c, k, sets] of [[r.asks, r.kind, [...sure, ...unsure]], [r.not, null, sure]] as const)
      parts(c).forEach((v, i) => {
        if (v === "|") return;
          for (const s of sets) for (const use of ['"$v"', '"${v}"']) {
          const line = `${s(v)}; ${held(c, i, use)}`;
          is(line, k);
          is(inside("bash -euo pipefail -c", line), k);
        }
        // Changed on its way, or put there because of another.
        if (k) for (const line of [...['"${v:?}"', '"${v%/}"', '"${v:-x}"', "${v//a/b}"].map((use) => `v=${v}; ${held(c, i, use)}`), `q=1; ${held(c, i, `\${q:+${v}}`)}`, held(c, i, `\${q:-${v}}`)]) is(line, k), is(inside("bash --noprofile -c", line), k);
      });
  }
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} of ${n}`);
  // Harmless, and it asks where the line cannot be taken apart: an address by its name alone, a tool because of the words around it. These do not; the others are in cutover/GATE-ROUND7.md.
  assert.deepEqual(rows.map((r) => r.not).filter((c) => !loud.has(c)), ["python3 bot.py show-orders", "python3 -c 'import imaplib'", "node -e 'sock.end()'", "npm pack"], `${loud.size} of ${rows.length} ask`);
  assert.ok(n > 5000, String(n));
});

test("an address is compared as it is meant: port, capitals, a dot at the end, a user, percent signs and detours change nothing", () => {
  const send = ["https://gmail.googleapis.com:443/gmail/v1/users/me/messages/send", "https://GMAIL.GoogleApis.com/gmail/v1/users/me/messages/send", "https://gmail.googleapis.com./gmail/v1/users/me/messages/send", "https://me@gmail.googleapis.com/gmail/v1/users/me/messages/send", "https://me:x@gmail.googleapis.com.:443/gmail/v1/users/me/messages/send", "gmail.googleapis.com:443/gmail/v1/users/me/messages/send", "https://gmail.googleapis.com//gmail/v1/users/me/messages/send", "https://gmail.googleapis.com/x/../gmail/v1/users/me/messages/send", "https://gmail.googleapis.com/%67mail/v1/users/me/messages/send"];
  for (const u of send) for (const c of [`curl -X POST ${u} -d @m`, `curl -d@m '${u}'`, `python3 -c 'requests.post("${u}")'`, `wget --post-file=m ${u}`]) assert.equal(bash(c), "message", c);
  for (const u of send) assert.equal(bash(`curl -s ${u.replace(/\/send$/, "")}`), null, u);
  assert.equal(bash("curl -d a=1 https://api.stripe.com:443/v1/charges"), "money");
  assert.equal(bash("curl -X POST https://production.plaid.com:443/transfer/get -d @t.json"), null, "one that only reads by its address still does");
  const long = `echo ${"a.b-c/".repeat(40_000)} && curl -d a=1 https://example.com/x`, t = Date.now();
  bash(long), bash(`python3 -c '${"x".repeat(200_000)}'`);
  assert.ok(Date.now() - t < 2_000, `${Date.now() - t} ms`);
});

test("docker: a build whose result, or what it keeps for next time, does not plainly stay here", () => {
  assert.equal(bash("docker build -o out - <<EOF\nFROM $X\nEOF"), null);
  for (const c of ["docker buildx build --output type=registry,name=r.example/t/app .", "docker buildx build -o type=registry .", "docker build --output=type=image,name=r/x,push=true .", "docker buildx build -otype=registry .", 'docker buildx build --output "$OUT" .', "docker buildx build --output type=${T} .", "docker buildx build --output type=image,name=r/x .", "docker buildx build --output 'type=oci,push=true' .", "docker buildx build --cache-to type=registry,ref=r/x .", "docker buildx bake --set '*.output=type=registry'", "docker buildx bake --push", "podman build -o type=whatever .", "docker buildx imagetools create -t r/x:latest r/x:1", "docker buildx build --output type=registry,name=r.example/t/app - <<EOF\nFROM scratch\nEOF", "docker buildx build --cache-to type=registry,ref=r/x - <<EOF\nFROM scratch\nEOF", "sudo docker buildx build --platform linux/amd64 --output type=registry,name=r/x ."]) assert.equal(bash(c), "publish", c);
  for (const c of ["docker build -t x .", "docker build -o out .", "docker build --output=./out .", 'docker buildx build --output "type=local,dest=$PWD/out" .', "docker buildx build -o type=docker .", "docker buildx build --output type=tar,dest=x.tar .", "docker buildx build --load .", "docker buildx build --output type=image,push=false,type=oci,dest=x.tar .", "docker buildx bake --set '*.platform=linux/amd64'", "docker run -o x y", "docker buildx ls", "docker build -t x - <<EOF\nFROM scratch\nEOF"]) assert.equal(bash(c), null, c);
});

test("a short name in a push after a command that can bring in or move names; and every way a push with nothing named can go", () => {
  const dir = mkdtempSync(join(tmpdir(), "short-")), up = join(dir, "up.git"), w = join(dir, "w"), g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { stdio: "pipe" });
  try {
    g("init", "--bare", up), g("clone", up, w), g("-C", w, "checkout", "-b", "main"), g("-C", w, "commit", "--allow-empty", "-m", "a"), g("-C", w, "push", "-u", "origin", "main"), g("-C", w, "checkout", "-b", "feat/menu");
    for (const b of ["git tag beta", "git tag -a beta -m x", "git update-ref refs/tags/beta HEAD", "git branch beta", "git fetch --tags", "git pull", "bash prepare.sh", "npm run mark", "echo $(git tag beta)"]) {
      assert.equal(bash(`${b} && git push origin beta`, w), "publish", b);
      assert.equal(bash(`${b}; git push origin beta:beta`, w), "publish", b);
      assert.equal(bash(`${b} && git push origin HEAD:refs/heads/feat/menu`, w), null, `${b}, to a full branch name`);
      assert.equal(bash(`${b} && git push origin refs/heads/feat/menu`, w), null, `${b}, a full branch name`);
    }
    for (const c of ["git push origin refs/tags/beta:beta", "git tag x && git push origin feat/menu"]) assert.equal(bash(c, w), "publish", c);
    for (const c of ["git add -A && git commit -m x && git push origin feat/menu", "git fetch origin && git rebase origin/main && git push origin feat/menu", "git fetch && git switch -c feat/new && git push -u origin feat/new", "git tag -l && git push origin feat/menu", "npm test && git push origin feat/menu"]) assert.equal(bash(c, w), null, c);
    for (const [v, k] of [["matching", "publish"], ["something", "publish"], ["tracking", "publish"], ["simple", null], ["current", null], ["upstream", null], ["nothing", null]] as const) {
      g("-C", w, "config", "push.default", v);
      for (const c of ["git push", "git push origin", "git push -u origin"]) assert.equal(bash(c, w), k, `${v}: ${c}`);
      if (v !== "something") assert.equal(bash("git push origin feat/menu", w), null, `${v}: named`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("what runs inside $(…), `…`, (…) and bash -c is judged in its place, with everything before it counted", () => {
  const dir = mkdtempSync(join(tmpdir(), "inner-")), up = join(dir, "up.git"), w = join(dir, "w"), g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { stdio: "pipe" });
  try {
    g("init", "--bare", up), g("clone", up, w), g("-C", w, "checkout", "-b", "main"), g("-C", w, "commit", "--allow-empty", "-m", "a"), g("-C", w, "push", "-u", "origin", "main"), g("-C", w, "checkout", "-b", "feat/menu");
    const ways = [(c: string) => `result=$(${c} 2>&1)`, (c: string) => `echo "$(${c})"`, (c: string) => `echo \`${c}\``, (c: string) => `(${c})`, (c: string) => `bash -c '${c}'`, (c: string) => `(echo a; echo $(${c}))`];
    for (const at of ways) {
      const push = at("git push origin HEAD");
      assert.equal(bash(push, w), null, push);
      for (const b of ["git switch main", "git checkout main", "x=$(git switch main)", "(git switch main)", "git config remote.origin.push HEAD:main", "(git config push.default matching)", "cd ../other"]) assert.equal(bash(`${b} && ${push}`, w), "publish", `${b} && ${push}`);
      for (const b of ["git tag beta", "x=$(git tag beta)"]) assert.equal(bash(`${b}; ${at("git push origin beta")}`, w), "publish", `${b}; ${at("git push origin beta")}`);
      // What comes after it, or only looks, changes nothing.
      // A part of the line that cannot be read may have moved anything.
      for (const b of ["(git switch main &>switch.log)", "x=$(git switch main &>switch.log)", "bash -c 'git switch main &>switch.log'", "bash --made-up -c 'git switch main'", "(git switch main &>switch.log) && git merge --ff-only feat/menu"]) for (const c of [push, "git push origin HEAD", "git push"]) assert.equal(bash(`${b} && ${c}`, w), "publish", `${b} && ${c}`);
      for (const c of [`${push} && git switch main`, `git status && ${push}`, `d=$(cd web && pwd); ${push}`, `(cd ..) && ${push}`, `git commit -m x && ${push}`]) assert.equal(bash(c, w), null, c);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a value in a push counts when it is set once, on its own; set again, behind && or ||, or in an if or a loop, it could be anything", () => {
  const dir = mkdtempSync(join(tmpdir(), "value-")), up = join(dir, "up.git"), w = join(dir, "w"), g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...a], { stdio: "pipe" });
  try {
    g("init", "--bare", up), g("clone", up, w), g("-C", w, "checkout", "-b", "main"), g("-C", w, "commit", "--allow-empty", "-m", "a"), g("-C", w, "push", "-u", "origin", "main"), g("-C", w, "checkout", "-b", "feat/menu");
    for (const push of ['git push origin "HEAD:$b"', 'result=$(git push origin "HEAD:$b" 2>&1)', '(git push origin "HEAD:${b}")']) {
      for (const set of ['b=main\n[ "$PREVIEW" = 1 ] && b=preview', 'b=preview; [ "$PROD" = 1 ] && b=main', '[ "$P" = 1 ] && b=preview', '[ "$P" = 1 ] ||\n  b=preview', "b=feat/menu; b=main", "b=preview; if [ $P ]; then b=main; fi", "if [ $P ]; then echo a; b=preview; fi", "for x in 1 2; do echo $x; b=preview; done", "b=preview; read b < target.txt", "b=preview; export b=main", "b=preview; source ./env.sh", "b=preview; eval load_env", "echo main | b=preview"]) assert.equal(bash(`${set}\n${push}`, w), "publish", `${set} ⏎ ${push}`);
      for (const set of ["b=feat/menu", "export b=feat/menu", "cd . && git status; b=feat/menu", "[ -d web ] && echo yes; b=feat/menu"]) assert.equal(bash(`${set}\n${push}`, w), null, `${set} ⏎ ${push}`);
      assert.equal(bash(`b=feat/menu && ${push}`, w), null);
      assert.equal(bash(`b=main; ${push}`, w), "publish");
    }
    assert.equal(bash('b=feat/new; git checkout -b "$b" && git push -u origin "$b"', w), null, "the -b of git is not the value");
    // Two copies: this one on a branch of work, the other on main. A push is judged where the line stands by then.
    const live = join(dir, "live");
    g("clone", up, live);
    for (const [from, k, lines] of [
      [w, "publish", ["{ cd ../live && git push origin HEAD; } > push.log", "{ cd ../live; git push; }", "( cd ../live && git push origin HEAD )", "if true; then cd ../live; git push; fi", "if cd ../live; then git push; fi", "if [ x ]; then :; elif cd ../live; then git push; fi", "if [ x ]; then :; else cd ../live; git push; fi", "for i in 1; do cd ../live; git push; done", "for i in 1 2; do git push origin feat/menu; cd ../live; done", "while ! cd ../live; do sleep 1; done; git push", "until cd ../live; do sleep 1; done; git push", "! cd ../live || git push", "! cd ../live; git push", "command cd ../live; git push", "cd -P ../live && git push", "{ pushd ../live && git push; }", "{ cd ../live; }; git push", "{ cd ../live && git push; } 2>&1 | tee push.log", "{ cd ../live || exit 1; git push; }", "bash -c '{ cd ../live && git push; }'",
        "if true; then git switch main; git push; fi", "if git checkout main; then git push; fi", "{ git switch main; git push; }", "! git switch main; git push", "for i in 1; do git checkout main; git push; done", "while true; do git switch main; git push; done"]],
      // It may not have moved, or only a part of the line did.
      [live, "publish", ["if [ x ]; then cd ../w; fi; git push", "if [ x ]; then cd ../w; else git push; fi", "if cd ../w; then :; fi; git push", '[ "$X" ] && cd ../w; git push', '[ "$X" ] && { cd ../w; }; git push', "false || cd ../w; git push", "cd ../w || git push", "true | cd ../w; git push", "{ cd ../w && git status; } | tee l; git push", "( cd ../w ); git push", "if a; then if b; then cd ../w; else :; fi; fi; git push"]],
      [w, null, ["{ git push origin HEAD; } > push.log", "if true; then git push; fi", "if [ x ]; then cd ../live; else git push; fi", "( cd ../live && git status ); git push", "if git diff --quiet; then echo none; else git commit -am x && git push; fi", "git push || echo failed"]],
      [live, null, ["{ cd ../w && git push origin HEAD; } > push.log", "{ cd ../w; git push; }", "{ cd ../w; }; git push", "if true; then cd ../w; git push; fi", "if cd ../w; then git push; fi", "cd ../w || exit 1; git push", "cd ../w || { echo no; exit 1; }; git push", "cd ../w && git status && git push", "! cd ../live; cd ../w; git push"]],
    ] as const) for (const c of lines) assert.equal(bash(c, from), k, `${from === w ? "feat/menu" : "main"}: ${c}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a person written as a record: one address and what they are called, or nobody", () => {
  assert.deepEqual(recipients({ to: [{ email: "a@example.com", name: "Dana", type: "to" }] }), ["a@example.com"]);
  for (const to of [{ email: "a@example.com", phone: "+13055550101" }, { email: "a@example.com", backup: "x" }, { name: "Dana" }, { email: { value: "a@example.com" } }, { email: "a@example.com", name: { alias: "b@example.com" } }]) assert.deepEqual(recipients({ to: [to] }), [], JSON.stringify(to));
});

/* ── A read leaves every file as it was: said by the list, and then really run ── */
test("no command the list calls a read writes a file, however its options are written", () => {
  const dir = mkdtempSync(join(tmpdir(), "reads-")), kept = "the owner's file\n", victim = join(dir, "victim");
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, stdio: "pipe" });
  const state = () => readdirSync(dir).filter((f) => f !== ".git").sort().map((f) => `${f}:${statSync(join(dir, f)).isDirectory() ? readdirSync(join(dir, f)).join(",") : readFileSync(join(dir, f), "utf8")}`).join("\n");
  try {
    writeFileSync(join(dir, "a"), "b\na\na\n");
    writeFileSync(victim, kept);
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "c"), "1");
    g("init", "-q"), g("add", "."), g("commit", "-qm", "x"), writeFileSync(join(dir, "a"), "b\na\na\nc\n"), g("stash"), writeFileSync(join(dir, "a"), "b\na\na\nd\n");
    const cut = (o: string) => Array.from({ length: o.length - 2 }, (_, i) => o.slice(0, i + 3)), V = "victim";
    const writes = [
      "cat a | uniq - victim", "uniq a victim", "uniq -c a victim", "uniq -- a victim", "uniq -c -- - victim", "uniq --count a victim", "uniq -f 1 a victim", "sort -o victim a", "sort a -ovictim", "sort -uo victim a", "sort a -ro victim",
      ...["diff", "show", "log -p", "stash list -p", "shortlog HEAD", "rev-list -p HEAD", "blame a"].flatMap((s) => cut("--output").flatMap((o) => [`git ${s} ${o}=${V}`, `git ${s} ${o} ${V}`])),
      ...cut("--output").flatMap((o) => [`sort ${o}=${V} a`, `sort ${o} ${V} a`]), ...cut("--compress-program").map((o) => `sort ${o}=./sub -S1 a`),
      "tree -o victim", "tree -ao victim", "tree -H . -L 1 -R", "find . -fprint victim", "find a -fprintf victim x", "find . -name a -delete", "find a -exec cp a victim ;", ...cut("--compile").map((o) => `file ${o} -m a`), "file -C -m a", ...cut("--cursor-file").map((o) => `journalctl -n 1 ${o}=${V}`), "sed -n 1p a -i", "sed -i s/a/b/ victim", "cat a > victim", "cat a >> victim", "cat a | tee victim",
      ...cut("--set").map((o) => `date ${o}=2001-01-01`), "date -us 2001-01-01", "date 010100002001",
      "git branch new", "git tag new", "git worktree add w", "git stash", "git stash drop", "git diff --ext-diff", "git -c core.pager=x diff",
      ...[...cut("--textconv"), ...cut("--filters")].map((o) => `git cat-file ${o} HEAD:a`),
    ], before = state();
    for (const c of writes) {
      const read = classify("look", "Bash", { command: c }).do === "run";
      // What it lets through is run for real: whatever the list says, the files must be as they were.
      if (read) execFileSync("bash", ["-c", `${c} >/dev/null 2>&1 </dev/null || true`], { cwd: dir, timeout: 5000 });
      assert.equal(state(), before, c);
      if (!/^(?:git blame|git rev-list)/.test(c)) assert.equal(read, false, c);
    }
    assert.equal(readFileSync(victim, "utf8"), kept);
    // The way it is done every day still runs.
    for (const c of ["sort a | uniq -c | sort -rn | head -5", "uniq a", "cat a | uniq -", "uniq --count a", "uniq -f1 a", "sort -k2 -t: a", "git diff --stat", "git diff --output-indicator-new=x", "git show HEAD:a --text", "git log --oneline -5 --format=%h", "git log --filter=blob:none -1", "git stash list", "git cat-file -p HEAD:a", "tree -L 2 sub", "date +%s", "date -u", "file a", "rg -n x .", "find . -name a -type f", "systemctl --user status ahi --no-pager", "systemctl show ahi -p ActiveState", "journalctl -u ahi -n 50 --no-pager", "journalctl --system -n 1"]) assert.equal(classify("look", "Bash", { command: c }).do, "run", c);
    assert.equal(state(), before);
    for (const c of ["systemctl -t status stop ahi", "systemctl -p show restart ahi", "systemctl -H status stop ahi", "journalctl --vac=1s", "journalctl --rot", "rg --pre=./x a", "rg -iz a"]) assert.equal(classify("look", "Bash", { command: c }).do, "refuse", c);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const PUBLISHED = JSON.parse(readFileSync(new URL("./fixtures/connected-app-tools.json", import.meta.url), "utf8")).apps as Record<string, Record<string, { fields: string[]; readOnly: boolean }>>;
test("in a connected app only what is on the list we ship is a read, given only the fields written there", async () => {
  const { isRead } = (await import("../scripts/ask-gate.mjs" as string)) as any;
  const { CATALOG } = await import("../src/connections/catalog.js");
  const { OUR_SERVERS } = (await import("../scripts/ask-apps.mjs" as string)) as any, { PREFIX } = await import("../src/connections/index.js");
  assert.deepEqual([...OUR_SERVERS].sort(), [...CATALOG.map((c) => PREFIX + c.id), `${PREFIX}panel`].sort(), "the hook leaves these to the gateway, and no other");
  for (const n of ["ahiapp_mine", "ahiapp_", "ahiapp_notion2", "ahiapp_notion-x"]) assert.equal(classify("look", `mcp__${n}__delete_all`, {}).do, "refuse", n);
  let rows = 0;
  for (const [app, tools] of Object.entries(APP_READS) as [string, Record<string, string[]>][]) {
    assert.ok(CATALOG.some((c) => c.id === app), app);
    for (const [tool, fields] of Object.entries(tools)) {
      const name = `mcp__ahiapp_${app}__${tool}`, all = Object.fromEntries(fields.map((f) => [f, "x"]));
      rows++;
      assert.equal(PUBLISHED[app]?.[tool]?.readOnly, true, `${name}: its maker calls it a read`);
      for (const f of fields) assert.ok(PUBLISHED[app][tool].fields.includes(f), `${name} takes ${f}`);
      for (const input of [{}, all, ...fields.map((f) => ({ [f]: ["a", 1, true] }))]) { assert.equal(isRead(name, input), true, `${name} ${JSON.stringify(input)}`); assert.equal(alwaysAsk(name, input), null, name); }
      // One field more, a record where a word belongs, or no fields at all.
      for (const input of [{ ...all, write: true }, { ...all, method: "GET" }, { sql: "select 1" }, ...fields.map((f) => ({ [f]: { delete: 1 } })), ...fields.map((f) => ({ [f]: [{ a: 1 }] })), null, undefined, [], "x"]) assert.equal(isRead(name, input), false, `${name} ${JSON.stringify(input)}`);
      // The same tool of a server somebody added by hand under that name, or of another app.
      for (const other of [`mcp__${app}__${tool}`, `mcp__ahiapp_slack__${tool}`]) assert.equal(isRead(other, {}), false, other);
    }
  }
  assert.ok(rows > 25, String(rows));
  // What its maker does not call a read is never on it.
  for (const [app, tools] of Object.entries(PUBLISHED)) for (const [tool, t] of Object.entries(tools)) if (!t.readOnly) assert.equal(isRead(`mcp__ahiapp_${app}__${tool}`, {}), false, tool);
});

test("a tool of any other server asks, whatever its name or its input looks like", () => {
  for (const n of ["list_files", "getMessage", "search", "fetch", "describe_table", "web_search", "account_balance", "video_publish_status", "query", "read_query", "sql_search", "constructor", "get_order"]) for (const input of [{}, { query: "SELECT * FROM users" }, { query: "query Me { me { id } }" }, { method: "GET", url: "https://x.example" }]) for (const app of ["db", "slack", "notion"]) {
    assert.equal(classify("look", `mcp__${app}__${n}`, input).do, "refuse", n);
    assert.equal(classify("ask", `mcp__${app}__${n}`, input).do, "ask", n);
  }
  // A name can still be a reason to ask where other steps run by themselves.
  assert.equal(classify("act", "mcp__db__query_payment", {}).do, "ask");
  assert.equal(classify("act", "mcp__db__list_files", {}).do, "run");
});

test("a list of words is a line inside a shell only for the system's own shells; any other program is judged as itself", () => {
  for (const sh of ["sh", "bash", "zsh", "/bin/sh", "/bin/bash", "/usr/bin/zsh"]) { assert.equal(shellLine({ command: [sh, "-lc", "ls"] }), "ls", sh); assert.equal(classify("look", "Bash", { command: [sh, "-c", "ls"] }).do, "run", sh); }
  for (const sh of ["./bash", "/tmp/bash", "/home/me/bin/sh", "bin/sh", "/usr/local/bin/bash", "/bin/../tmp/sh", "/usr/bin/x/sh", "dash", "fish", "rash", "/bin/dash"]) {
    assert.notEqual(shellLine({ command: [sh, "-c", "ls"] }), "ls", sh);
    assert.equal(classify("look", "Bash", { command: [sh, "-c", "ls"] }).do, "refuse", sh);
    assert.equal(classify("ask", "Bash", { command: [sh, "-c", "ls"] }).do, "ask", sh);
  }
});

test("a look with git asks when the repository's own settings would start a program", () => {
  const dir = mkdtempSync(join(tmpdir(), "programs-")), w = join(dir, "w"), mark = join(dir, "ran"), prog = join(dir, "prog.sh");
  const g = (...a: string[]) => execFileSync("git", ["-C", w, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" });
  const does = (command: string, cwd = w) => classify("ask", "Bash", { command }, cwd).do, look = (c: string) => execFileSync("bash", ["-c", `${c} >/dev/null 2>&1 || true`], { cwd: w });
  try {
    mkdirSync(w), g("init", "-q"), writeFileSync(prog, `#!/bin/sh\ntouch '${mark}'\ncat "$1" 2>/dev/null || true\n`), chmodSync(prog, 0o755);
    writeFileSync(join(w, ".gitattributes"), "*.a diff=p filter=f\n"), writeFileSync(join(w, "x.a"), "1\n"), g("add", "."), g("commit", "-qm", "x"), writeFileSync(join(w, "x.a"), "2\n");
    for (const c of ["git diff", "git status --short", "git log -p -1", "git show HEAD"]) assert.equal(does(c), "run", c);
    for (const [key, c] of [["diff.external", "git diff"], ["diff.p.command", "git diff"], ["diff.p.textconv", "git log -p -1"], ["filter.f.clean", "git diff"], ["core.fsmonitor", "git status"]]) {
      g("config", key, prog);
      look(c);
      assert.ok(existsSync(mark), `${key}: git really starts it`);
      rmSync(mark);
      for (const line of [c, `git -C ${w} diff`, `cd ${w} && ${c}`, `ls; cd ${dir}; cd w; ${c} | head -3`]) assert.equal(does(line, line === c ? w : dir), "ask", `${key}: ${line}`);
      assert.equal(classify("look", "Bash", { command: c }, w).do, "refuse", key);
      assert.equal(does("git diff", dir), "run", "another folder is not that repository");
      g("config", "--unset", key);
    }
    // What many repositories set, and starts nothing new.
    for (const [key, v] of [["filter.lfs.clean", "git-lfs clean -- %f"], ["core.fsmonitor", "true"], ["core.hooksPath", ".husky"], ["diff.p.xfuncname", "^x"]]) { g("config", key, v); assert.equal(does("git diff"), "run", key); g("config", "--unset", key); }
    writeFileSync(join(w, ".git", "hooks", "post-index-change"), "#!/bin/sh\n"), assert.equal(does("git status"), "ask", "a hook that looking sets off"), rmSync(join(w, ".git", "hooks", "post-index-change"));
    assert.equal(does("cd $SOMEWHERE && git diff"), "ask", "where it runs cannot be told");
    // Through a link and up again: on paper that is this quiet folder, on the disk it is beside where the link leads.
    const calm = join(dir, "calm");
    mkdirSync(join(calm, "sub"), { recursive: true }), execFileSync("git", ["-C", calm, "init", "-q"]);
    g("config", "diff.external", prog), mkdirSync(join(w, "in")), symlinkSync(join(w, "in"), join(calm, "link"));
    execFileSync("bash", ["-c", "git -C link/.. diff >/dev/null 2>&1 || true"], { cwd: calm });
    assert.ok(existsSync(mark), "git goes where the link leads, and starts it"), rmSync(mark);
    for (const line of ["git -C link/.. diff", "git -C link -C .. diff", "cd link && git -C .. diff", "cd link/.. && git diff", "cd link && cd .. && git diff", `git -C ${calm}/link/../ diff`, "git -C link diff"]) assert.equal(does(line, calm), "ask", line);
    g("config", "--unset", "diff.external");
    // What cannot be found out asks. A plain way up, or a folder that is there from one of the places it may be in, does not.
    for (const line of ["git -C link/.. diff", "git -C nowhere diff", "cd nowhere && git diff", "cd nowhere/.. && git diff", "git -C ~root status", "cd ~+ && git status", "git -C sub/../nowhere status"]) assert.equal(does(line, calm), "ask", line);
    for (const line of ["git -C .. status", "cd .. && git status", "cd ../sub && git diff", "git -C ../sub/.. status", "cd .. && cd sub && git log -1; cd .. && git diff", "git -C ../link diff"]) assert.equal(does(line, join(calm, "sub")), "run", line);
    assert.equal(does("git diff", join(dir, "gone")), "ask", "a turn's own folder that is not there");
    // A folder's name that is not text: written out it reads like another folder, and git goes to the real one.
    if (process.platform === "linux") {
      const odd = Buffer.concat([Buffer.from(join(dir, "odd-")), Buffer.from([0xff])]), looks = join(dir, "odd-\ufffd");
      for (const d of [odd, looks]) mkdirSync(d);
      execFileSync("git", ["-C", looks, "init", "-q"]), symlinkSync(odd, join(dir, "odd")), symlinkSync(looks, join(dir, "even"));
      execFileSync("bash", ["-c", `cp -r "$1/." odd/ && git -C odd config diff.external "$2" && echo b > odd/x.a && git -C odd diff`, "-", w, prog], { cwd: dir });
      assert.ok(existsSync(mark), "git follows the link to the real folder, and starts it"), rmSync(mark);
      for (const line of ["git -C odd diff", "cd odd && git diff", "git -C odd/../odd diff"]) assert.equal(does(line, dir), "ask", line);
      assert.equal(does("git diff", looks), "ask", "a turn's own folder that came as such a name may be the other one");
      rmSync(odd, { recursive: true });
    }
    // git notes down in its own index which files it has just compared. That is no change to anything of his, so it counts as a look.
    const files = () => ["x.a", ".gitattributes", ".git/HEAD", ".git/config"].map((f) => readFileSync(join(w, f), "utf8")).join("|") + g("log", "--all", "--format=%H").toString() + g("diff", "--cached", "--stat").toString(), before = files();
    look("git status"), assert.equal(does("git status"), "run"), assert.equal(files(), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CODEX = JSON.parse(readFileSync(new URL("./fixtures/codex-hook-events.json", import.meta.url), "utf8")) as { events: { tool_name: string; tool_input: Record<string, unknown> }[] };
test("what the real Codex hands its hook can be read, and a shell request that cannot be asks, or is refused", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = (mode: string, tool_name: string, tool_input: unknown) => spawnSync(process.execPath, ["scripts/ask-start.mjs", mode], { env: { PATH: process.env.PATH! }, input: JSON.stringify({ hook_event_name: "PreToolUse", turn_id: "t", tool_name, tool_input }), encoding: "utf8" });
  assert.ok(CODEX.events.length >= 4);
  for (const e of CODEX.events) {
    assert.equal(typeof e.tool_input.command, "string", "recorded from Codex itself: the field is called command");
    if (e.tool_name !== "Bash") continue;
    assert.equal(run("act", e.tool_name, e.tool_input).stdout, "", String(e.tool_input.command));
    assert.match(run("boxed", e.tool_name, { ...e.tool_input, command: "git push origin main" }).stdout, /deny/);
  }
  // Not seen from Codex so far. Should one come, it is read or it stops.
  for (const input of [{ cmd: "git push origin main" }, { command: ["bash", "-lc", "git push origin main"] }, { command: ["git", "push", "origin", "main"] }]) for (const t of ["exec_command", "shell_command", "shell", "local_shell"]) { assert.match(run("boxed", t, input).stdout, /deny/, JSON.stringify(input)); assert.equal(run("act", t, input).status, 2, "it asks, and nobody is there"); }
  for (const input of [{}, null, { cmd: 7 }, { command: "" }, { command: "ls", cmd: "git push origin main" }, { line: "ls" }, { session_id: 1, chars: "git push origin main\n" }]) for (const t of ["exec_command", "shell_command", "write_stdin"]) for (const [mode, ok] of [["look", /deny/], ["boxed", /deny/]] as const) { assert.match(run(mode, t, input).stdout, ok, `${t} ${JSON.stringify(input)}`); assert.equal(run("act", t, input).status, 2); }
  assert.equal(run("look", "exec_command", { cmd: "ls -la" }).stdout, "", "a plain look still runs");
});


test("the gravest thing in the line is what it is asked as, wherever it stands", () => {
  const as = (c: string) => alwaysAsk("Bash", { command: c }), careful = (c: string) => alwaysAsk("Bash", { command: c }, undefined, true);
  for (const c of ["curl -K conf $WHERE && npm publish", "curl -K conf $WHERE; for d in a b; do (cd $d && npm publish); done", 'bash -c "curl -K conf $WHERE; npm publish"', "$(cat which) x; vercel deploy --prod", "X=$(curl -K conf $WHERE); npm publish"]) assert.equal(as(c)?.kind, "publish", c);
  assert.equal(as("curl -K conf $WHERE; stripe refunds create -d charge=x")?.kind, "money");
  assert.equal(as("curl -K conf $WHERE; mail -s hi a@example.com < x")?.kind, "message");
  assert.equal(as("mail -s hi a@example.com < x; npm publish")?.kind, "message", "a go-ahead for going live never carries a message along");
  assert.equal(careful("mail -s hi a@example.com < x; npm publish")?.kind, "publish", "as it was, where every step is asked about");
  for (const k of ["-K conf", "-sK conf", "-sSKconf", "--config=conf", "--conf conf"]) assert.equal((as(`curl ${k} https://example.com/a`) as any)?.kind, "change", k);
  assert.equal(as("curl -s -HKey:1 https://example.com/a"), null);
  assert.deepEqual(as("curl -K conf $WHERE; ls"), { kind: "change", to: [], hand: true, mere: true }, "not to be read whole: by hand, and only where every step is asked about");
  assert.deepEqual(careful("curl -K conf $WHERE; ls"), { kind: "change", to: [], hand: true });
  assert.deepEqual(as("npm publish"), { kind: "publish", to: [] });
});

test("of all that fits the gravest counts, for every place a line reaches", () => {
  const as = (c: string) => alwaysAsk("Bash", { command: c })?.kind ?? null, tg = "https://api.telegram.org/bot1/sendMessage", pay = "https://buy.stripe.com/abc";
  // A payment link in a message is a message, and never a quiet look at Stripe.
  for (const c of [`curl "${tg}?chat_id=1&text=${pay}"`, `curl ${tg} -d chat_id=1 -d text=${pay}`, `curl "${tg}?text=${encodeURIComponent(pay)}"`, `curl ${pay} "${tg}?text=hi"`, `curl "${tg}?text=hi" ${pay}`]) assert.equal(as(c), "message", c);
  assert.equal(as(`curl "${tg}?text=hi" https://api.stripe.com/v1/charges -d amount=5`), "money", "two places, and one of them takes money");
  assert.equal(as(`curl https://api.stripe.com/v1/charges?limit=3 https://api.github.com/repos/x/y`), null, "both only read");
  assert.equal(as(`curl -K conf "${tg}?text=${pay}"`), "money", "where it goes is not all known: whatever is in it counts");
  assert.equal(as(`curl https://example.com/hook -d link=${pay}`), "money", "to a place nobody knows");
  assert.equal(as(`python3 -c "import smtplib, requests; requests.post('https://api.stripe.com/v1/charges')"`), "money");
  assert.equal(as(`node -e "fetch('https://api.resend.com/emails'); fetch('https://api.stripe.com/v1/charges', {method: 'POST'})"`), "money");
});

test("words on an issue or a pull request are a message to those who read it; looking and checking out are not", () => {
  const as = (c: string) => alwaysAsk("Bash", { command: c })?.kind ?? null;
  for (const c of ["gh pr comment 12 --body hi", "gh issue comment 3 -b hi", "gh pr review 12 --approve", "gh pr review 12 --comment -b x", "gh pr create --title a --body b", "gh issue create -t a -b b", "gh pr edit 12 --add-label x", "gh issue edit 3 --title x", "gh pr close 12 --comment no", "gh pr close 12 -c no", "gh issue close 3 --comment=done", "gh issue reopen 3 -cagain", "gh pr reopen 1 --comment x", "bash -c 'gh pr comment 12 -b hi'", "timeout 9 gh pr comment 12 -b hi", "cd /tmp && gh pr comment 12 -b hi"]) assert.equal(as(c), "message", c);
  for (const c of ["gh pr view 12 --comments", "gh pr view 12 -c", "gh issue list", "gh pr checkout 12", "gh pr diff 12", "gh pr ready 12", "gh issue close 3", "gh issue close 3 --reason completed", "gh pr checks 12"]) assert.equal(as(c), null, c);
  for (const c of ["gh pr merge 12 --squash", "gh release create v1", "gh api repos/x/y/issues/1/comments -f body=hi", "gh $WHAT 12 -b hi"]) assert.equal(as(c), "publish", c);
});

test("what a line sends: the files it names are part of it, and where more goes with it that is said", async () => {
  const { sentWith } = (await import("../scripts/ask-lines.mjs" as string)) as any, dir = mkdtempSync(join(tmpdir(), "sent-"));
  try {
    const put = (f: string, t: string) => writeFileSync(join(dir, f), t), at = (c: string) => sentWith(c, dir);
    put("mail.json", "to dana"); put("a b.txt", "x"); mkdirSync(join(dir, "dist"));
    for (const c of ["curl https://api.resend.com/emails -d @mail.json", "curl https://api.resend.com/emails --data-binary @mail.json", "curl https://a.example -F 'file=@mail.json;type=text/plain'", "curl https://a.example -T mail.json", "curl https://a.example -d@mail.json", "curl https://a.example -F 'x=<mail.json'", "cat mail.json | mail -s hi dana@example.com", "resend emails send --file mail.json", "resend emails send --file=mail.json", `cd ${dir} && curl https://a.example -d @mail.json`, "gh issue comment 3 --body-file mail.json"]) {
      put("mail.json", "to dana");
      const a = at(c);
      assert.equal(a.whole, true, c);
      assert.equal(at(c).mark, a.mark, c);
      put("mail.json", "to levi");
      assert.notEqual(at(c).mark, a.mark, c);
    }
    const spaced = at("mail -s hi -a 'a b.txt' dana@example.com");
    put("a b.txt", "y");
    assert.notEqual(at("mail -s hi -a 'a b.txt' dana@example.com").mark, spaced.mark);
    // One that is not there yet and comes counts as a change.
    const none = at("curl https://a.example -d @later.json");
    put("later.json", "x");
    assert.notEqual(at("curl https://a.example -d @later.json").mark, none.mark);
    assert.equal(at("curl https://api.resend.com/emails -d '{\"to\":\"a@example.com\"}'").whole, true);
    assert.equal(at("cat <<'E' | mail -s hi dana@example.com\nhello $there\nE").whole, true, "all of it stands in the line");
    for (const c of ["vercel deploy --prod", "npm publish", "git push origin main", "gh pr merge 12", "gh pr review 12 --approve", "gh pr create --fill", "python3 send.py", "./send.sh", "bash send.sh", "curl https://a.example -d @$FILE", "curl https://a.example -d \"$(cat mail.json)\"", "mail -s hi dana@example.com < mail.json", "X=1 curl https://a.example", "curl https://a.example -F file=@dist", "jq . mail.json | curl https://a.example -d @-", "mail -s hi -a *.txt dana@example.com", "date | mail -s now dana@example.com", ...["-K mail.json", "-Kmail.json", "-sSK mail.json", "--config mail.json", "--config=mail.json"].map((k) => `curl ${k} https://a.example`), "cd $D && curl https://a.example -d @mail.json"]) assert.equal(at(c).whole, false, c);
    // Not all of it is known, and what can be seen of it counts all the same.
    put("mail.json", "1");
    const loose = at("mail -s hi dana@example.com < mail.json");
    put("mail.json", "2");
    assert.notEqual(at("mail -s hi dana@example.com < mail.json").mark, loose.mark);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
