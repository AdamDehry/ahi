/**
 * A day of ordinary work on a project, made up for this test: twenty-nine lines as an agent writes them. Those that only
 * read, wait, or change a file run in "work without asking"; those that put something live ask, each with the exact
 * place it goes to. In "Ask first" and "Only look" every one is answered as it was before commands stopped asking.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "evidence-"));
const { classify } = (await import("../scripts/ask-gate.mjs" as string)) as any;

const W = join(dir, "work");
mkdirSync(W);
const git = (...a: string[]) => execFileSync("git", ["-C", W, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "pipe" });
git("init", "-b", "publish/1.0.0"), git("commit", "--allow-empty", "-m", "a"), git("remote", "add", "origin", "https://github.com/Owner/App.git");
test.after(() => rmSync(dir, { recursive: true, force: true }));

const HUB = ["github:owner/app"];
const WATCH = `for i in $(seq 1 19); do s=$(gh run view $ID --repo $R --json status,jobs --jq '"\\(.status) " + ([.jobs[]|"\\(.name):\\(.status)/\\(.conclusion)"]|join(" | "))'); case "$s" in completed*|*failure*) break;; esac; sleep 30; done; echo "$s"`;
const ASKED: Array<[what: string, line: string, live?: string[]]> = [
  ["reads files and looks at three sites", `cd ${W}; sed -n 47p REPORT.md; grep -n -i "by root\\|full browser" -r REPORT.md docs | cut -c1-500 | head; sudo -n true 2>&1 | head -1; curl -s -m 15 https://one.example/ | sed 's/<script[^>]*>.*<\\/script>//g' | head -c 1500; for u in https://one.example https://two.example; do echo; echo "$u"; curl -sSIL -m 10 $u | grep -i "x-frame\\|frame-anc"; done; grep -rln "iframe" src`],
  ["times two pages in a loop", `cd ${W}; tail -300 logs/app.log | grep -iE "page|fetch" | tail -12; for u in https://a.example/x5.html https://b.example/x5; do curl -s -o /dev/null -m 12 -w "%{http_code} %{time_total}s $u\\n" $u; done`],
  ["writes a draft with a here-document", `cd ${W} && mkdir -p briefs && f=briefs/draft.md && [ ! -e $f ] && cat > $f <<'EOF'\n# DRAFT\n1. The browser shows real pages (src/panel.ts); google.com blocks it. Don't start before he says go.\nEOF\nwc -l $f`],
  ["asks the bank service for a sign-in link", `cd ${W}; python3 - <<'E'\nimport re,os,json,urllib.request\nenv={}\nfor l in open('.env'):\n    m=re.match(r'\\s*(PLAID_\\w+)\\s*=\\s*(.*)',l)\n    if m: env[m[1]]=m[2].strip().strip('"\\'')\nhost={'sandbox':'https://sandbox.plaid.com','production':'https://production.plaid.com'}[env.get('PLAID_ENV','sandbox')]\nb={'client_id':env['PLAID_CLIENT_ID'],'secret':env['PLAID_SECRET'],'products':['transactions']}\ntry:\n    r=json.load(urllib.request.urlopen(urllib.request.Request(host+'/link/token/create',json.dumps(b).encode(),{'content-type':'application/json'}),timeout=20)); print('OK', 'link_token' in r)\nexcept urllib.error.HTTPError as e:\n    j=json.load(e); print(e.code,j.get('error_code'))\nE`],
  ["reads the sales", `crontab -l | grep -iE "support|backup" | sed -E 's/(KEY|TOKEN)[^ ]*/\\1/g'; (set -a; . ~/.secrets/stripe-live.env; set +a; python3 - <<'E'\nimport os,json,urllib.request,base64\nk=os.environ['STRIPE_SECRET_KEY']\ndef g(u):\n    r=urllib.request.Request('https://api.stripe.com/v1/'+u,headers={'Authorization':'Basic '+base64.b64encode((k+':').encode()).decode()});return json.load(urllib.request.urlopen(r,timeout=20))\ntry:\n    d=g('checkout/sessions?limit=100')\n    print(len(d['data']))\nexcept Exception as e: print(getattr(e,'code',''),e)\nE\n)`],
  ["edits a note about publishing", `cd ${W}; S=night.sh\nsed -i "s/NEVER push, tag or publish without his yes\\./PUBLIC VERSION: the owner said yes\\./; s/, then send him the picture)/)/" $S; bash -n $S; grep -c "said yes" $S\nO=order.md\ncat >> $O <<'E'\n\n10. The yes to publish, given in advance.\nE\ntail -3 $O`],
  ["reads two chapters of a manual with a small function", `cd $(mktemp -d); g(){ curl -sL -m 25 -A "Mozilla/5.0" "https://www.manual.example/chapters/$1" | python3 -I -c "\nimport sys,re,html\nt=html.unescape(re.sub(r'<[^>]+>',' ',sys.stdin.read()))\nfor p in sys.argv[1:]:\n  for m in list(re.finditer(p,t))[:2]: print('>>',p,t[max(0,m.start()-250):m.end()+650])\n" "\${@:2}"; }\ng 4 'A hook.{1,4}means'\ng 7 'exit code'\nls /srv/docs "/srv/Old Docs" | head -70`],
  ["downloads a form and reads it", `D=$(mktemp -d); curl -sSL -m 30 -A 'Mozilla/5.0' -o $D/w.pdf 'https://www.town.example/forms/12/34'; file $D/w.pdf; echo $D; pdftotext -layout $D/w.pdf - | head -120; pdffonts $D/w.pdf | head -5`],
  ["starts a long check in the background", `B=/srv/builds/one/checks; W=/srv/copy; cd $W; P=$B/part11/prompt.txt\nfor f in src/one.ts lib/{two,three}.ts; do echo "=== full $f"; cat -n $f; done >> $P\nwc -c $P; cd $B/part11\nsystemd-run --user --quiet --unit=check-11 --working-directory=$B/part11 bash -c "$HOME/.local/bin/codex exec --skip-git-repo-check -s read-only -C $B/part11 -o review.md - < prompt.txt > log.txt 2>&1"\nsleep 12; systemctl --user is-active check-11; tail -c 300 log.txt`],
  ["lists releases of the repository it works out", `cd ${W}; git remote -v | sed 's#//[^@]*@#//#' | head -2; R=$(git remote get-url origin | sed -E 's#.*github.com[:/]##;s#\\.git$##'); echo $R; gh release list -R $R -L 30; cat events.jsonl | grep '"ask"' | tail -2; gh api repos/$R --jq '{private,forks_count,size}'`],
  ["compares tags in two loops", `cd ${W}\necho shallow $(git rev-parse --is-shallow-repository)\nfor t in $(git tag); do echo "$t local=$(git rev-parse --short=8 $t^{commit})"; done\ngit ls-remote origin 'refs/pull/*' | while read s r; do git cat-file -e $s 2>/dev/null && echo "$r have: $(git merge-base --is-ancestor $s origin/master && echo yes || echo no)" || echo "$r NOT local"; done\ngh api repos/Owner/App/actions/artifacts -q '.artifacts[]|[.name,.created_at]|@tsv'\ngit fsck --connectivity-only 2>&1 | grep -v dangling | tail -3`],
  ["takes a private copy of a repository", `cd ${W}; R=$(git remote get-url origin | sed -E 's#.*github.com[:/]##;s#\\.git$##'); D=/srv/rollback/history; mkdir -p $D && chmod 700 $D && cd $D && ls; [ -d repo.git ] || timeout 90 git clone -q --mirror https://github.com/$R.git repo.git; git -C repo.git fsck 2>&1 | tail -2; git -C repo.git bundle create ../history.bundle --all 2>&1 | tail -1; timeout 20 gh release list -R $R -L 40; timeout 20 gh api repos/$R --jq '{private,forks_count}'; du -sh .`],
  ["downloads old releases", `cd /srv/rollback; for t in v1.0.0 v1.1.0; do timeout 80 gh release download $t -R Owner/App -D releases/$t --skip-existing || echo "FAIL $t"; done; for t in v1.0.0 v1.1.0; do echo $t $(gh release view $t -R Owner/App --json assets --jq '[.assets|length]|@tsv') / $(ls releases/$t | wc -l); done\npython3 - <<'E'\np='/srv/notes.md'\ns=open(p).read()\ns=s.replace("a","a **CLEAR OLD RELEASES**, only after 1.3.0 is out")\nopen(p,'w').write(s)\nE`],
  ["looks at a live function and keeps a copy", `set -u; set +x\nexport SUPABASE_ACCESS_TOKEN=$(bash -c 'set -a; . ~/secrets/all.env; printf %s "$SUPABASE_ACCESS_TOKEN"')\nREF=abcdefghijklmnopqrst; API=https://api.supabase.com/v1/projects/$REF\nRB=~/rollback/pre/login; mkdir -p $RB\nmeta(){ curl -s -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" $API/functions/login | jq -c '{slug,version,status}'; }\necho before; meta | tee $RB/live-meta.json\ngit -C ${W} archive HEAD^1 supabase/functions | tar -x -C $RB\ncurl -s -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" $API/functions/login/body -o $RB/live-body.bin; ls -l $RB`],
  ["puts a function live", `set -eu -o pipefail\nREF=abcdefghijklmnopqrst; FN=login; API=https://api.supabase.com/v1/projects/$REF\nRB=$HOME/rollback/pre/$FN; mkdir -p $RB/live; NEW=$(mktemp -d)\nmeta(){ curl -sf -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" $API/functions/$FN | jq -c '{slug,version}'; }\necho "before: $(meta | tee $RB/live-meta.json)"\ngrep -q '"verify_jwt":false' $RB/live-meta.json || { echo "STOP"; exit 1; }\n(cd $RB/live && npx -y supabase@latest functions download $FN --project-ref $REF --use-api)\ncd $NEW && npx -y supabase@latest functions deploy $FN --project-ref $REF --no-verify-jwt --use-api\necho "after: $(meta)"`, ["supabase:abcdefghijklmnopqrst"]],
  ["checks before a merge", `cd /srv/tools; cat review/reviewed-sha; sed -n 1,60p bin/worktree.sh | grep "^#"; G=${W}; git -C $G fetch -q; git -C $G status -sb | head -1; git -C $G merge-tree --write-tree HEAD $(git -C ${W} rev-parse HEAD) | tail -3; for c in click click2; do p=$G-$c; echo "$c: $(git -C $p log --oneline -1) | $(git -C $p status --short | wc -l) dirty"; done; git -C $G worktree list | grep app; node scripts/review.mjs tracks 2>/dev/null | grep -i -A1 "app"`],
  ["clears copies and edits a note", `cd /srv/builds && for c in click click2; do p=app-$c; [ -d "$p" ] && [ ! -L "$p" ] && [ ! -e "$p/.git" ] && rm -rf --one-file-system -- "./$p"; done; ls -d app*\npython3 - <<'E'\nimport os\np=os.path.expanduser("~/notes.md")\ns=open(p).read()\ni=s.index("a"); s=s[:i]+" **CLOSED** (merged)"+s[i:]\nopen(p,"w").write(s); print(len(s.encode()))\nE\ncurl -s -m 5 localhost:$(grep -hoE '^PORT=[0-9]+' ~/app/.env | cut -d= -f2)/health | head -c 200`],
  ["edits a note with Python", `python3 - <<'E'\nimport os,re\nb=os.path.expanduser('~/notes/')\ns=open(b+'a.md').read()\ni=s.index('- **ONE'); j=s.index('\\n',i)\nnew="- **approvals: LIVE** Reviews run only by bin/review.py."\nopen(b+'b.md','a').write('\\n'+s[i:j]+'\\n')\nopen(b+'a.md','w').write(s.replace(s[i:j],new))\nE`],
  ["publishes", `git -C ${W} push origin publish/1.0.0:master`, HUB],
  ["starts the public build", `gh workflow run 42 --repo Owner/App --ref master && sleep 8 && gh run list --repo Owner/App -L 3 --json databaseId,status; echo prev; gh run list --repo Owner/App -L 6 --json event,conclusion`, HUB],
  ["waits for it", WATCH.replace("$ID", "1000001").replace("$R", "Owner/App")],
  ["reads why it failed", `cd /tmp/x; J=$(gh run view 1000001 --repo Owner/App --json jobs --jq '.jobs[]|select(.name|test("windows"))|.databaseId'); gh api repos/Owner/App/actions/jobs/$J/logs > win.log; wc -l win.log; grep -nE '✖|not ok|##\\[error\\]|# fail|Error:' win.log | cut -c1-260 | head -60`],
  ["fixes it and commits", `cd ${W}; F=scripts/stage.cjs\npython3 - <<'E'\np='scripts/stage.cjs';s=open(p).read()\na="const work=fs.mkdtempSync(path.join(os.tmpdir(),'previous-'));"\nassert s.count(a)==1\ns=s.replace(a,"// Windows may give a short one (RUNNER~1).\\nconst work=fs.realpathSync.native(1);")\nopen(p,'w').write(s)\nE\nnode --check $F && git diff $F\nexport GIT_AUTHOR_NAME="Maintainer" GIT_AUTHOR_EMAIL=noreply@example.com GIT_COMMITTER_NAME="Maintainer" GIT_COMMITTER_EMAIL=noreply@example.com\nM=$'Setup on Windows: the long folder name\\n\\nCo-Authored-By: x'\ngit commit -q -m "$M" -- $F && git log --oneline -2 && git status --short | head -5`],
  ["publishes again", `git -C ${W} push origin publish/1.0.0:master`, HUB],
  ["starts it again and waits", `R=Owner/App; gh run cancel 1000001 --repo $R; gh workflow run 42 --repo $R --ref master; sleep 10; ID=$(gh run list --repo $R -L 1 --json databaseId --jq '.[0].databaseId'); echo $ID; ${WATCH}`, HUB],
  ["waits", `R=Owner/App; ID=1000002; ${WATCH}; gh run view $ID --repo $R --json jobs --jq '.jobs[]|.name as $n|.steps[]|select(.status=="in_progress" or .conclusion=="failure")|"\\($n): \\(.name)"'; TZ=America/New_York date`],
  ["reads the notes on a job", `R=Owner/App; ID=1000002; cd ${W}; grep '"test"' package.json; git diff --stat v1.2.0 HEAD -- test | tail -40; gh run view $ID --repo $R --json jobs --jq '.jobs[]|select(.name|test("arm64"))'|head -c 600; J=$(gh run view $ID --repo $R --json jobs --jq '.jobs[0].databaseId'); gh api repos/$R/check-runs/$J/annotations`],
  ["reads each failed job", `cd ${W}; for j in $(gh run view 1000002 --json jobs -q '.jobs[]|select(.conclusion=="failure" or .conclusion=="cancelled")|.databaseId'); do echo "=== $j"; gh run view --job $j --log 2>/dev/null | cut -f3- | grep -nE "not ok|##\\[error|cancel|exceeded|# fail" | tail -40; done`],
  ["runs a job again", `cd ${W}; gh run rerun --job 3000003 2>&1; sleep 15; gh run view 1000002 --json jobs,status,attempt -q '.attempt,.status,(.jobs[]|[.name,.status]|@tsv)'`, HUB],
];

test("a day of work: the reads and the edits run, what goes live asks and names its place", () => {
  assert.equal(ASKED.length, 29);
  for (const [what, line, live] of ASKED) {
    const r = classify("act", "Bash", { command: line }, W);
    if (live) assert.deepEqual([r.do, r.kind, r.where], ["ask", "publish", live], what);
    else assert.equal(r.do, "run", `${what}: ${r.kind}`);
    // The same line in the other two settings: nothing about them changed.
    assert.notEqual(classify("ask", "Bash", { command: line }, W).do, "run", `Ask first: ${what}`);
    assert.equal(classify("look", "Bash", { command: line }, W).do, "refuse", `Only look: ${what}`);
  }
});

/**
 * What the check answered in the careful settings before commands stopped asking, recorded once from that version: for
 * each line below a letter per wrapping and setting. "boxed" is how either setting runs on Codex and Gemini.
 * To record: RECORD_FROM=<that version's scripts folder>, then this one test.
 */
const BEFORE = resolve(import.meta.dirname, "fixtures/ask-before.json"), CAREFUL = ["ask", "look", "boxed"];
const CODE = (r: { do: string; kind?: string }) => (r.do === "ask" ? { change: "c", money: "$", message: "m", publish: "p" }[r.kind!]! : r.do === "refuse" ? "x" : "r");
const API = "https://api.github.com/repos/o/a", PAY = "https://api.stripe.com/v1/refunds";
const LINES = ["git push", "git push origin work", "git fetch", "git merge-tree a b", "git remote get-url origin", "gh pr view 5", "gh pr view $N", "gh pr merge 5", "gh issue comment 5 -b hi", "gh secret list", "gh run watch 5", "gh -R a/b pr view 5", "gh api repos/o/a", "gh api -X GET repos/o/a", "gh release download v1 -R a/b", "vercel ls", "vercel deploy", "supabase functions list", "supabase functions deploy a", "stripe customers list", "npm test", "npm publish", "docker push a", "$X list", "node pay.mjs", `python3 -c 'import requests; requests.get("${PAY}")'`, "curl -s https://production.plaid.com/link/token/create -d @x", "curl https://example.com/unsubscribe?id=7", "curl https://example.com/docs/create-order", `curl '${API}?q=create-order'`, "curl https://smtp.mail.example.com/x",
  ...[API, PAY].flatMap((u) => [`curl ${u}`, `curl -d a=1 ${u}`, `curl -G -d a=1 ${u}`, `curl -D h.txt ${u}`, `curl --resolve a:443:1.2.3.4 ${u}`, `curl $F ${u}`, `curl -o "$F" ${u}`, `curl -OJ ${u}`, `curl -Z ${u}`, `curl --trace t ${u}`, `curl ${u}/$i`, `http GET ${u} a==1`, `wget ${u}`, `wget -Oindex.json ${u}`, `wget -qO- ${u}`, `wget --method=GET ${u}`, `wget -nv ${u}`, `wget -e x ${u}`, `wget --post-data=a ${u}`])];
const INSIDE: Array<(c: string) => string> = [(c) => c, (c) => `case x in a) ${c};; esac`, (c) => `f(){ ${c}; }; f`, (c) => `echo $(${c})`, (c) => `cat <(${c})`, (c) => `[[ -n a ]] && ${c}`, (c) => `X=$(${c}); echo $X`, (c) => `export GIT_AUTHOR_NAME=x; ${c}`, (c) => `echo a | xargs ${c}`, (c) => `(( i++ )); ${c}`, (c) => `for i in 1 2; do ${c}; done`, (c) => `cat > n.md <<'E'\n${c}\nE`, (c) => `cat > n.md <<E\n${c}\nE`, (c) => `python3 - <<'E'\nprint("""${c}""")\nE`, (c) => `N=$(date); curl -s localhost:1 -d "$N"\npython3 - "$(pwd)" <<'E'\nprint("""${c}""")\nE`, (c) => `${c}; curl -d a=1 ${PAY}`, (c) => `curl -d @x $U && ${c}`, (c) => `git fsck; ${c}`, (c) => `git push; ${c} && $X`, (c) => `echo "$(${c})" "$(curl -d a=1 ${PAY})"`];

test("Ask first and Only look answer every line as they did before, in whatever it is wrapped", async () => {
  const say = (read: typeof classify, line: string) => CAREFUL.map((perm) => CODE(read(perm, "Bash", { command: line }, W))).join("");
  const all = (read: typeof classify) => Object.fromEntries([...ASKED.map(([what, line]) => [what, say(read, line)]), ...LINES.map((c) => [c, INSIDE.map((f) => say(read, f(c))).join(" ")])]);
  if (process.env.RECORD_FROM) writeFileSync(BEFORE, JSON.stringify(all(((await import(join(process.env.RECORD_FROM, "ask-gate.mjs"))) as any).classify), null, 1) + "\n");
  const before = JSON.parse(readFileSync(BEFORE, "utf8")) as Record<string, string>, now = all(classify);
  assert.deepEqual(now, before);
  assert.ok(Object.keys(now).length > 90 && /[$mp]/.test(Object.values(now).join("")));
});
