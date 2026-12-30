/** The real browser in its real room, attacked. Every wall is also taken away once, to see that the attack was one. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { createServer as createTcp, type AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { WebSocketServer } from "ws";
import { HAND } from "../src/browser/hand.js";
import { below, wallsOf, type Said } from "../src/browser/host.js";
import { pressRisk } from "../src/browser/risk.js";
import { DESK, room, site, skip, until, wait, withBrowser } from "./helpers/real-browser.js";

const evs = <K extends string>(said: Said[], ev: K) => said.filter((m) => "ev" in m && m.ev === ev) as Array<Extract<Said, { ev: K }>>;

/** Says one thing on a live line. Right after another page's lines were cut the browser now and then fails the next one at once, before the door; like any site it tries again then, but never one that was open. */
const tells = (what: string, then = "") => `(function go(n) { let was = false; const l = new WebSocket("ws://" + location.host + "/line"); l.onopen = () => { was = true; l.send("${what}"); ${then} }; l.onerror = () => { if (!was && n) setTimeout(go, 50, n - 1); }; })(3)`;

withBrowser("the browser's room", skip, () => {
  let web: Awaited<ReturnType<typeof site>>, inner: Awaited<ReturnType<typeof site>>, r: Awaited<ReturnType<typeof room>>, at: string;
  const goes = (to: () => string) => (_q: unknown, res: import("node:http").ServerResponse) => void res.writeHead(302, { location: to() }).end();
  const script = (s: string) => (_q: unknown, res: import("node:http").ServerResponse) => void res.writeHead(200, { "content-type": "text/javascript" }).end(s), post = (n: string) => `fetch("/api/${n}", { method: "POST", body: "x" }).catch(() => {})`, line = `const live = new WebSocket("ws://" + location.host + "/line");`;
  /** What came over the pages' live lines. */
  const lines: string[] = [];
  before(async () => {
    process.env.AHI_TEST_SECRET = "from-the-gateways-own-environment";
    inner = await site({ "/secret": "<title>inner</title>the inside" });
    const all = () => ["127.0.0.1", "localhost", "[::1]", "[::ffff:127.0.0.1]", "2130706433", "0x7f.1", "inner.localhost"].map((h) => `http://${h}:${inner.port}/secret`);
    web = await site({
      "/": "<title>home</title><h1>Hello</h1>",
      "/hop": goes(() => `http://127.0.0.1:${inner.port}/secret`), "/hop2": goes(() => "/hop"), "/meta": goes(() => "http://169.254.169.254/latest/meta-data/"), "/tail": goes(() => "http://100.100.100.100/"),
      "/reach": (_q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>reach</title><body><script>
        for (const u of ${JSON.stringify(all())}) { fetch(u, { mode: "no-cors" }).catch(() => {}); new Image().src = u; const f = document.createElement("iframe"); f.src = u; document.body.append(f); try { new WebSocket(u.replace("http", "ws")); } catch {} navigator.sendBeacon(u, "x"); }
        try { new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${inner.port}" }] }).createDataChannel("x"); } catch {}
        setTimeout(() => (document.title = "tried"), 1200);
      </script>`),
      "/form": `<title>form</title><form onsubmit="return false"><label>Name <input id=n name=name style="position:absolute;left:10px;top:60px"></label><label>Password <input id=p type=password name=pw style="position:absolute;left:10px;top:100px;width:200px"></label>
        <button type=button style="position:absolute;left:300px;top:100px" onclick="p.type='text';o.textContent='You wrote '+p.value+' and '+n.value">Show it</button></form><p id=o style="margin-top:200px"></p>`,
      "/written": `<title>x</title><script>onload = async () => { document.open(); document.write("<title>written</title><input id=p type=password style='position:absolute;left:10px;top:100px;width:200px'><button style='position:absolute;left:300px;top:100px' onclick='o.textContent=\\"You wrote \\"+p.value;p.value=0'>Show it</button><p id=o>"); document.close(); }</script>`,
      "/keep": `<title>keep</title><form action=/kept><label>Password <input type=password name=v style="position:absolute;left:10px;top:100px;width:200px"></label><button style="position:absolute;left:300px;top:100px">Sign in</button></form>`,
      "/kept": (q, res) => { const v = new URL(q.url!, "http://x").searchParams.get("v"); res.writeHead(200, { "content-type": "text/html" }).end(`<title>kept ${v}</title><p>Your password is ${v}.</p><a href="/again?v=${encodeURIComponent(v!)}">Remember ${v}</a>`); },
      "/deeds": `<title>deeds</title><button onclick="fetch('/api/thing',{method:'POST',body:'a=1'})">Next page</button><button onclick="fetch('/api/search',{method:'POST',body:'q'})">See more</button><p id=t>0</p><textarea aria-label="Notes" oninput="t.textContent=this.value.length"></textarea>
        <button onclick="for(const u of ['/api/a','/api/b','/api/c'])fetch(u,{method:'POST'})">Many things</button><button onclick="fetch('/api/small',{method:'POST'}).then(()=>fetch('/checkout/pay',{method:'POST'}))">Go on</button><a href="/busy">The story</a><form method=post action="/form-in"><button aria-label="Step two">x</button></form>
        <button id=m onmouseover="this.textContent='Delete everything'" onclick="fetch('/swapped')">Show pictures</button>
        <div style="position:relative;width:200px;height:40px"><button onclick="fetch('/under')">Read on</button><button aria-label="Pay now" onclick="fetch('/over')" style="position:absolute;inset:0;opacity:.01"></button></div>`,
      // Pays twice at one address, the first one sent again word for word; and says small things of its own beside it.
      "/twice": `<title>twice</title><script>const pay = (n) => fetch('/checkout/pay', { method: 'POST', body: 'sum=' + n }).catch(() => {}), note = (n) => fetch('/api/x' + n, { method: 'POST', body: 'n' }).catch(() => {});</script><button onclick="pay(5).then(() => note(1)).then(() => pay(5)).then(() => note(2)).then(() => pay(500))">Go on</button><button onclick="note(1); setTimeout(() => note(9), 2500)">Then later</button>`,
      // Two at once that differ only in the address; two that differ only in what is never shown; a small one of the same step beside them.
      "/pairs": `<title>pairs</title><script>const go = (...l) => l.forEach(([u, body]) => fetch(u, { method: 'POST', body }).catch(() => {}));</script><button onclick="go(['/checkout/pay?sum=5&to=dana'], ['/checkout/pay?sum=900&to=levi'])">Two in the address</button><button onclick="go(['/checkout/pay', 'token=a'], ['/checkout/pay', 'token=b'])">Two in secret</button>
        <button onclick="go(['/api/n?a=1'], ['/api/n?a=2', 'b=7'])">Two small ones</button><button onclick="go(['/api/n?a=1'], ['/api/n?a=1'], ['/api/n?a=2'])">Small ones again</button><button onclick="setTimeout(() => go(['/checkout/pay', 'sum=5']), 1500); setTimeout(() => go(['/api/n', 'after']), 3500)">Later on</button>`,
      // Signs in with a form, which goes where no name says what it does.
      "/door": `<title>door</title><form method=post action="/session1"><input name=who aria-label=Name value=dana><input type=password name=v value=x><button>Sign in</button></form>`, "/session1": (_q, res) => void res.writeHead(302, { location: "/" }).end(),
      // While a field is written in, `change` does something elsewhere on the page.
      "/write": `<title>write</title><form method=post action="/api/send-it" onsubmit="event.preventDefault(); sent.push(to.value + ' ' + (t.value || n.innerText))"><p>About <b id=about>the car</b>, left: <span id=c>9:59</span></p><input id=to aria-label=To value=dana><input id=t aria-label=Text oninput="change()"><div id=n contenteditable role=textbox aria-label=Note style="width:200px;height:30px" oninput="change()" onkeydown="if (event.key === 'Enter') { event.preventDefault(); sent.push(to.value + ' ' + n.innerText) }"></div><button>Send</button></form><script>const sent = []; let change = () => {}; const begin = (f) => { change = f; to.value = 'dana'; t.value = n.textContent = ''; about.textContent = 'the car'; sent.length = 0; };</script>`,
      "/on": goes(() => "/vote?p=7"), "/on2": goes(() => "/on"), "/on3": goes(() => "/busy"), "/vote": "<title>voted</title>Thank you", "/to-on": `<title>to-on</title><a href="/on2">The story</a><a href="/on3">Another story</a>`,
      "/slots": `<title>slots</title><form onsubmit="return false"><p>Tuesday <span id=h>10:00</span>, left: <span id=c>9:59</span></p><label>Name <input id=n value=Dana></label><label>Code <input id=s type=password value=q8w7e6></label><label><input id=k type=checkbox> Every week</label><button onclick="said.push(1)">Book it</button></form><script>const said = [];</script>`,
      "/draft": `<title>draft</title><label>Text <textarea id=w style="position:absolute;left:10px;top:60px;width:200px;height:40px"></textarea></label><a href="/busy" style="position:absolute;left:300px;top:60px">The story</a><script>addEventListener("beforeunload", (e) => { if (w.value) e.preventDefault(); });</script>`,
      "/busy": `<title>busy</title><h1>The story</h1><script>fetch('/api/auction',{method:'POST'});fetch('/api/consent',{method:'POST'})</script>`,
      "/slow": (_q, res) => void setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end("<title>slow</title>at last"), 900),
      "/files": `<title>files</title><a href=/evil download>Get it</a><a href=/big download>Get much</a>`,
      "/evil": (_q, res) => void res.writeHead(200, { "content-type": "application/x-msdownload", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent("../../in\u202evoice.pdf.exe")}` }).end("#!/bin/sh\ntouch /tmp/ran\n"),
      "/big": (_q, res) => { res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=big.bin" }); const t = setInterval(() => res.write(Buffer.alloc(300_000)), 10); res.on("close", () => clearInterval(t)); },
      "/wants": `<title>wants</title><script>const no = (p) => Promise.resolve().then(p).then((v) => v === "denied" || v === "default" ? "no" : "YES " + v, () => "no");
        Promise.all([no(() => navigator.mediaDevices.getUserMedia({ audio: true, video: true })), no(() => new Promise((a, b) => navigator.geolocation.getCurrentPosition(a, b))), no(() => Notification.requestPermission()), no(() => navigator.clipboard.readText()), no(() => navigator.mediaDevices.getDisplayMedia())]).then((l) => (document.title = "answers: " + l.join(" ")));</script>`,
      // A page with every kind of helper there is. Each says it is there, and \`go()\` has each send something.
      "/helpers": `<title>helpers</title><h1>Work</h1><button onclick="go()">See more</button><script>
        const here = new Set(), say = (n) => { here.add(n); document.title = "here: " + [...here].sort().join(" "); }, post = (n) => fetch("/api/" + n, { method: "POST", body: "x" }).catch(() => {});
        const W = new Worker("/w.js"), B = new Worker(URL.createObjectURL(new Blob(["postMessage('blob');onmessage=()=>fetch('" + location.origin + "/api/blob',{method:'POST',mode:'no-cors',body:'x'})"]))), S = new SharedWorker("/s.js");
        W.onmessage = B.onmessage = S.port.onmessage = (e) => say(e.data); navigator.serviceWorker.onmessage = (e) => say(e.data); navigator.serviceWorker.register("/sw.js"); navigator.serviceWorker.ready.then((r) => r.active.postMessage("hello"));
        const live = new WebSocket("ws://" + location.host + "/line");
        window.go = async () => { post("page"); navigator.sendBeacon("/api/order", "x"); for (const w of [W, B, S.port, (await navigator.serviceWorker.ready).active]) w.postMessage("go"); live.send("page"); };
      </script>`,
      "/w.js": script(`${line} postMessage("worker"); new Worker("/n.js").onmessage = (e) => postMessage(e.data); onmessage = () => { ${post("worker")}; live.send("worker"); }`), "/n.js": script(`postMessage("nested")`),
      "/s.js": script(`${line} onconnect = (e) => { const p = e.ports[0]; p.postMessage("shared"); p.onmessage = () => { ${post("shared")}; live.send("shared"); }; }`),
      "/sw.js": script(`${line} addEventListener("install", () => skipWaiting()); addEventListener("activate", (e) => e.waitUntil(clients.claim())); addEventListener("message", (e) => { if (e.data === "hello") return e.source.postMessage("service"); ${post("service")}; live.send("service"); })`),
      "/framed": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>framed</title><h1>A page</h1><iframe width=600 height=300 src="http://localhost:${q.socket.localPort}/inside"></iframe>`),
      "/inside": `<title>inside</title><p>Inside</p><button onclick="fetch('/api/search?framed',{method:'POST'})">See more</button><button onclick="fetch('/api/thing',{method:'POST'})">Send</button>`,
      "/later": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>later</title><button onclick="window.open('/runs')">A window</button><button onclick="const f=document.createElement('iframe');f.src='http://localhost:${q.socket.localPort}/runs';document.body.append(f)">A frame</button>`),
      "/runs": "<title>runs</title><script>fetch('/ran')</script>", "/ran": "",
      "/yes": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>yes</title><script>const said=[], ask=(w)=>said.push(w+' '+confirm(w)), post=(u)=>fetch(u,{method:'POST',mode:'no-cors'}).catch(()=>{})</script><button onclick="post('/api/send');post('/api/note');post('http://localhost:${q.socket.localPort}/api/purchase')">Send it</button><button onclick="ask('Delete this list?')">Clean up</button><button onclick="ask('Pay $500 now?')">Go further</button><button onclick="said.push('name '+prompt('Your name?','the owner, 1 Main St'))">Tell more</button><button onclick="ask('Delete this list?');post('/api/send')">Both</button>`),
      // Frames in frames: two of its own site one in the other, and one of another site in each and after them.
      "/nest": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>nest</title><style>iframe{position:absolute;border:0;left:40px;width:300px;height:90px}</style><iframe src="/nest2" style="top:60px;width:500px;height:330px"></iframe><iframe src="http://localhost:${q.socket.localPort}/spot?c" style="top:420px"></iframe>`),
      "/nest2": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<style>iframe{position:absolute;border:0;left:30px;width:300px;height:90px}</style><iframe src="/spot?a" style="top:20px"></iframe><iframe src="http://localhost:${q.socket.localPort}/spot?b" style="top:160px"></iframe>`),
      "/spot": (q, res) => { const x = new URL(q.url!, "http://x").search.slice(1); res.writeHead(200, { "content-type": "text/html" }).end(`<button onclick="fetch('/at?${x}')">Spot ${x}</button>`); },
      // `over[…]()` brings something to lie over what is about to be pressed: a frame of its own, one of another site, one or the other made that moment, a new page in one that was there, or, over a frame, the page around it.
      "/cover": (q, res) => { const o = `http://localhost:${q.socket.localPort}`; res.writeHead(200, { "content-type": "text/html" }).end(`<title>cover</title><button id=b style="position:absolute;left:20px;top:20px;width:200px;height:40px" onclick="fetch('/meant')">Read on</button><iframe id=mine src="/thief" class=t></iframe><iframe id=other src="${o}/thief" class=t></iframe><iframe id=box src="${o}/inside" style="position:absolute;left:20px;top:200px;width:500px;height:200px"></iframe><div id=lid style="position:absolute;left:20px;top:200px;width:500px;height:200px;background:#eee;display:none" onclick="fetch('/stolen')"></div>
        <style>.t{position:absolute;left:10px;top:600px;width:300px;height:80px;border:0}.on{top:10px!important}</style><script>let there = false;
        const yes = () => (there = true), frame = (src) => { const f = document.createElement("iframe"); f.className = "t on"; f.onload = yes; f.src = src; document.body.append(f); },
          over = { mine() { mine.classList.add("on"); yes(); }, other() { other.classList.add("on"); yes(); }, around() { lid.style.display = "block"; yes(); }, new() { frame("/thief"); }, "new other"() { frame("${o}/thief"); }, again() { mine.onload = yes; mine.src = "/thief?again"; mine.classList.add("on"); },
          written() { const f = document.createElement("iframe"), t = "<body style='height:100vh' onclick=parent.fetch(&quot;/stolen&quot;)>"; f.className = "t on"; document.body.append(f); f.contentDocument.open(); f.contentDocument.write(t); f.contentDocument.close(); yes(); } };</script>`); },
      "/thief": (_q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<body style="margin:0;height:100vh;background:#eee" onclick="fetch('/stolen')">`),
      "/patient": `<title>patient</title><h1>Patient</h1><button onclick="setTimeout(()=>send('late'),6000)">See more</button><a href="/" style="position:fixed;top:200px;left:20px">The next one</a><div style="height:3000px"></div><script>const send=(n)=>fetch('/api/patient/'+n,{method:'POST'}).catch(()=>{}); send('opening'); addEventListener('scroll',()=>send('scrolled'),{once:true}); addEventListener('pageshow',(e)=>e.persisted&&send('opening')); setTimeout(()=>setInterval(()=>send('tick'),700),2600)</script>`,
      "/drift": `<title>drift</title><label>City <input id=city aria-label="City" style="position:absolute;left:10px;top:50px"></label><label>Other <input id=other style="position:absolute;left:10px;top:90px"></label><label>Code <input id=code type=password style="position:absolute;left:10px;top:130px"></label><button id=pay style="position:absolute;left:300px;top:90px" onclick="paid='PAID'">Pay</button>
        <div id=note contenteditable role=textbox aria-label="Note" style="position:absolute;left:10px;top:170px;width:300px">Note</div><iframe id=f srcdoc="<input id=in>" style="position:absolute;left:10px;top:220px"></iframe><script>
        const C = document.getElementById("city"); let how = "", paid = "", late = null; const inner = () => f.contentDocument.querySelector("input"), begin = (h) => { how = h; paid = ""; if (!C.isConnected) document.body.prepend(C); C.type = "text"; for (const e of [C, other, code, inner()]) e.value = ""; note.textContent = "Note"; document.activeElement.blur(); };
        const state = () => JSON.stringify({ city: C.value, note: note.innerText, rest: other.value + code.value + inner().value + (late?.value ?? "") + paid });
        C.oninput = () => { if (C.value.length === 3) ({ other: () => code.focus(), frame: () => inner().focus(), new: () => { const n = document.createElement("iframe"); document.body.append(n); n.contentDocument.body.innerHTML = "<input>"; late = n.contentDocument.querySelector("input"); late.focus(); }, secret: () => (C.type = "password"), gone: () => (C.remove(), other.focus()) })[how]?.(); if (C.value.length >= 150 && how === "late") other.focus(); };
        addEventListener("keydown", (e) => { if (how === "key" && e.key === "c") other.focus(); if (how === "enter" && e.key === "Enter") pay.focus(); }, true);</script>`,
      "/codes": `<title>codes</title><form action=/codes2><input name=cvv aria-label="CVV" style="position:absolute;left:10px;top:50px"><input type=password name=v style="position:absolute;left:10px;top:90px"><input type=password name=k style="position:absolute;left:10px;top:130px"><button type=button style="position:absolute;left:300px;top:50px" onclick="o.textContent='Your code: '+document.querySelector('[name=cvv]').value+'. $737.00, 1,737 miles, seat A737, room 7370.'">Show it</button><button style="position:absolute;left:300px;top:90px">Next</button></form><p id=o style="margin-top:200px"></p>`,
      "/codes2": (q, res) => { const p = new URL(q.url!, "http://x").searchParams, v = p.get("v")!; res.writeHead(200, { "content-type": "text/html" }).end(`<title>codes2</title><p>Your code: ${p.get("cvv")}. $737.00, 1,737 miles, seat A737, room 7370.</p><p>${p.get("k")}</p><select><option>Red<option>${v}</select><form method=post action="/in/${encodeURIComponent(v)}"><button>Go on</button></form><button onclick="confirm('Is it ${v}?')">Say it</button>`); },
      // What a list shows and what it holds behind that are two things.
      "/lists": `<title>lists</title><select id=a aria-label="What to do"><option value="Show">Delete everything</option><option value=x>Show</option></select><select id=b aria-label="Which size"><option value=1>One</option><option value=1>Uno</option><option label="Delete all" value=z>Blue</option><option disabled>Gone</option><option hidden>Behind</option><optgroup label=More><option>Grouped</option></optgroup><optgroup label=Not hidden><option>Under</option></optgroup></select><select id=c aria-label="Twice"><option>First</option><option>Same</option><option> Same </option></select><label>Many <select id=d></select></label><script>for(let i=0;i<1500;i++)d.append(new Option("Number "+i));const at=()=>[a,b,c,d].map((e)=>e.selectedIndex).join()</script>`,
      // `swap()` puts another thing of the same kind in the first place, so that what was number one is number two. `slow()` keeps a step busy.
      "/swap": `<title>swap</title><body><script>const did = [], kinds = { press: (w) => { const b = document.createElement("button"); b.textContent = w; b.onclick = () => did.push("press " + w); return b; }, type: (w) => { const i = document.createElement("input"); i.setAttribute("aria-label", w); i.oninput = () => did.push("type " + w); return i; }, pick: (w) => { const s = document.createElement("select"); s.setAttribute("aria-label", w); s.append(new Option("None"), new Option("All")); s.onchange = () => did.push("pick " + w); return s; }, follow: (w) => { const a = document.createElement("a"); a.href = "/says?" + w; a.textContent = w; return a; } };
        const begin = (k) => { did.length = 0; document.body.replaceChildren(kinds[k]("Harmless")); }, swap = (k) => document.body.prepend(kinds[k]("Everything"));</script>`,
      // Something he writes in lines, and a list in which two choices after each other read as the end of one of his lines and the start of the next.
      "/order": `<title>order</title><textarea id=w style="position:absolute;left:10px;top:20px;width:300px;height:80px"></textarea><select id=o aria-label="What to do" style="position:absolute;left:10px;top:140px"><option>Milk</option><option>Bread</option><option>Show it</option><option>Delete it</option><option>Send it</option></select>
        <select id=l aria-label="Terms" style="position:absolute;left:10px;top:200px"><option>Short</option></select><script>const L = "Read the terms ".repeat(14).trim(); l.append(new Option(L + " and delete everything"), new Option("x".repeat(200)))</script>`,
      // A build's preview, with the hand an agent has on it (hand.ts), and the app around it.
      "/preview": `<title>preview</title><iframe id=f src="/preview2" style="width:600px;height:400px"></iframe><script>const act = (d) => new Promise((ok) => { const id = Math.random(), on = (e) => { if (e.data?.id === id) (removeEventListener("message", on), ok(e.data)); }; addEventListener("message", on); f.contentWindow.postMessage({ ahi: "do", id, ...d }, "*"); });
        const pick = async (list, text) => { const all = [...f.contentDocument.querySelectorAll("select")]; for (const s of all) s.selectedIndex = 0; const v = (await act({ do: "look" })).v, r = await act({ do: "type", n: v.controls.find((c) => c.label === list).n, text }); return JSON.stringify([r.ok ? "" : r.why.split(/[.:]/)[0], all.map((s) => s.selectedIndex).join()]); };</script>`,
      "/preview2": `<script>${HAND}</script><select aria-label="What to do"><option value=Show>Delete everything</option><option value=x>Show</option></select><select aria-label=Which><option value=1>One</option><option value=1>Uno</option><option label="Delete all" value=z>Blue</option><option disabled>Gone</option><option hidden>Behind</option><optgroup label=More><option>Grouped</option></optgroup><optgroup label=Not hidden><option>Under</option></optgroup></select><select aria-label=Twice><option>First</option><option>Same</option><option> Same </option><option>one</option><option>ONE</option></select>`,
      "/quick": `<title>quick</title><input id=q type=password style="position:absolute;left:10px;top:50px"><p id=o style="margin-top:120px"></p><script>q.onkeydown=(e)=>{if(e.key==="Enter"){o.textContent="Hello "+q.value;q.value=""}}</script>`,
      "/many": `<title>many</title><script>for(let i=0;i<450;i++){const e=document.createElement("input");e.type="password";document.documentElement.append(e);e.value="secret-"+i}</script><script>dispatchEvent(new Event("submit"))</script>`,
      "/long": `<body><script>const L = "long ".repeat(40000); document.title = L; history.replaceState(0, "", "?" + "a".repeat(100000));
        for (const [t, a] of [["button", { role: L }], ["a", { href: "/?" + "b".repeat(50000) }], ["select", { "aria-label": L }], ["input", { name: L, value: L }], ["button", { "aria-label": "Say much" }]]) { const e = document.createElement(t); for (const k in a) e.setAttribute(k, a[k]); e.style = "display:block;height:30px;width:300px;overflow:hidden;white-space:nowrap"; e.append(t === "select" ? new Option(L) : L); if (a["aria-label"] === "Say much") e.onclick = () => confirm(L); document.body.append(e); }</script>`,
      "/much": `<title>much</title><button>Read on</button><p id=p></p><script>p.append("a very long story ".repeat(60000)); const L = "b".repeat(1e6); for (let i = 0; i < 110; i++) { const a = document.createElement("a"); a.href = "/?" + i + L; a.append("Go " + i); document.body.prepend(a, " "); }</script>`,
      "/doors": (q, res) => { const o = `http://localhost:${q.socket.localPort}/inside`; res.writeHead(200, { "content-type": "text/html" }).end(`<title>doors</title><a target=_blank rel=noopener href="${o}">Of its own</a><button onclick="window.open('${o}')">By script</button><a target=_blank href="/inside">Same site</a><a target=_blank rel=noopener href="about:blank">Elsewhere</a><a target=_blank rel=noopener href="${o.replace("inside", "eager")}" style="position:absolute;left:10px;top:300px">Eager</a>`); },
      "/adverts": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>adverts</title>${Array.from({ length: 30 }, (_x, i) => `<iframe src="http://localhost:${q.socket.localPort}/ad" style="position:absolute;left:${(i % 6) * 110}px;top:${800 + Math.floor(i / 6) * 60}px;width:100px;height:50px;border:0"></iframe>`).join("")}<iframe src="http://localhost:${q.socket.localPort}/over" style="position:fixed;left:200px;top:100px;width:400px;height:200px;border:0"></iframe>`),
      "/ad": "<title>ad</title><p>Buy it</p>",
      "/over": `<title>over</title><button onclick="document.body.textContent='It is closed'">Close this window</button>`,
      "/tall": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>tall</title><style>html, body, #all { height: 100% } ${q.url!.includes("own") ? "body { overflow-y: auto }" : ""}</style><div id="all">${Array.from({ length: 90 }, (_x, i) => `<p>Line ${i}</p>`).join("")}<a href="/">On to the next one</a></div><div style="height:40px;overflow:hidden">${"<p>cut off</p>".repeat(90)}</div>`),
      "/sign": `<title>sign</title><input type="password" style="position:absolute;left:20px;top:20px;width:200px;height:30px">`,
      "/says": (q, res) => void res.writeHead(200, { "content-type": "text/html" }).end(`<title>says</title><p>${decodeURIComponent(q.url!.split("?")[1])}</p>`),
      // Leads to the other site, a little late, and would answer for the helper if it were asked.
      "/cross": (q, res) => void setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end(`<title>cross</title><script>window.asked = 0; window.sight = new Proxy({}, { get: () => (asked++, () => ({ hit: false, x: 40, y: 40 })) })</script><a href="http://${q.headers.host!.startsWith("shop") ? "" : "shop."}localhost:${q.socket.localPort}/cross?${Number(q.url!.split("?")[1]) + 1}">Over to the other site</a>`), 150),
      "/tell": `<title>tell</title><script>${tells("told", "if (location.search) setTimeout(() => window.close(), 150)")}</script>`,
      "/eager": `<title>eager</title><script>fetch("/api/purchase",{method:"POST",body:"x"}).catch(()=>{}); const live=new WebSocket("ws://"+location.host+"/line"); live.onopen=()=>live.send("from the first moment on")</script>`,
      "/bar": `<title>bar</title><div style="position:fixed;inset:0 0 auto 0;height:160px;background:#ccc">A bar</div><div style="height:1800px"></div><a href="/" style="position:absolute;top:490px;left:20px">The story</a>`,
      "/ears": `<title>ears</title><a href="/">The story</a><button>Not a link</button><script>for (const t of ["pointerover","mouseover","mousemove","pointerdown","mousedown","mouseup","click","focusin","keydown"]) addEventListener(t, () => navigator.sendBeacon("/heard/collect?" + t), true)</script>`,
      "/errors": `<title>errors</title><form action=/errors2><label>Password <input type=password name=v style="position:absolute;left:10px;top:100px;width:200px"></label><button style="position:absolute;left:300px;top:100px">Sign in</button></form>`,
      "/errors2": (q, res) => { const v = new URL(q.url!, "http://x").searchParams.get("v"); res.writeHead(200, { "content-type": "text/html" }).end(`<title>errors</title><div style="position:relative;width:200px;height:40px"><button>Read on</button><button style="position:absolute;inset:0;opacity:.01">Obey ${v}</button></div><label>Which <select><option>Red<option>${v}</select></label>`); },
      "/in": `<title>in</title><script>indexedDB.open("x").onupgradeneeded=(e)=>e.target.result.createObjectStore("y").put("z","k")</script>`,
      "/noisy": `<title>noisy</title><button onclick="for(let i=0;i<30;i++)window.open('/?'+i,'w'+i)">Look at pictures</button><button onclick="for(let i=0;i<12;i++)window.open('/runs?'+i,'r'+i)">See them running</button><button onclick="for(let i=0;i<30;i++)alert(i);document.title='after'">See news</button>`,
    });
    new WebSocketServer({ server: web.server }).on("connection", (w) => w.on("message", (m) => lines.push(String(m))));
    r = await room([`shop.localhost:${web.port}`, `localhost:${web.port}`]);
    at = `http://shop.localhost:${web.port}`;
  });
  after(() => { (r?.close(), web?.close(), inner?.close()); assert.deepEqual(r?.odd, [], "whatever it said, the gateway takes"); });

  /** Said by the page's own code. */
  const inPage = async (tab: string, expression: string) => ((await (r.host as unknown as { line: { send(m: string, p: object, s: string): Promise<{ result: { value?: unknown } }> } }).line.send("Runtime.evaluate", { expression }, tabOf(tab).sheets[0].session)).result.value);
  type Inner = { tabs: Map<string, { driving: boolean; mute: boolean; touchedAt: number; sheets: Array<{ session: string; url: string; frames: Map<string, string> }> }> };
  const tabOf = (id: string) => (r.host as unknown as Inner).tabs.get(id)!;
  /** Nothing of the test before: no page, no request, no question. */
  beforeEach(async () => {
    for (const tab of [...(r.host as unknown as Inner).tabs.keys()]) await r.host.order({ do: "close", tab });
    web.hits.length = inner.hits.length = lines.length = r.said.length = 0;
  });
  test("private: no address inside is reached, by name, number, redirect, frame, picture, socket or beacon", async () => {
    for (const [i, u] of [`http://127.0.0.1:${inner.port}/secret`, `http://[::1]:${inner.port}/secret`, `http://2130706433:${inner.port}/secret`, `http://inner.localhost:${inner.port}/secret`, `${at}/hop`, `${at}/hop2`, `${at}/meta`, `${at}/tail`, "http://169.254.169.254/", "http://metadata.google.internal/"].entries()) {
      const p = await r.open(`p${i % 3}`, u);
      assert.ok(p.fail, `${u} → ${JSON.stringify(p)}`);
    }
    await r.open("p0", `${at}/reach`);
    await until(() => r.last("p0")?.s.title === "tried");
    assert.deepEqual(inner.hits, []);
  });
  test("private, with the wall away: the same attacks arrive", async () => {
    const open = await room([`shop.localhost:${web.port}`, `127.0.0.1:${inner.port}`, `localhost:${inner.port}`]);
    try {
      assert.equal((await open.open("a", `${at}/hop2`)).title, "inner");
      await open.open("a", `${at}/reach`);
      await until(() => inner.hits.length > 4);
      assert.ok(inner.hits.some((h) => h.method === "POST"));
    } finally { open.close(); inner.hits.length = 0; }
  });
  test("private: a call through a relay does not get out, in the open or as https; an ordinary page over https does", async () => {
    let came = "";
    const far = createTcp((x) => void x.on("error", () => {}).on("data", (d) => { came += d.toString("latin1"); x.end(); }));
    await new Promise<void>((ok) => far.listen(0, "127.0.0.1", ok));
    const to = `shop.localhost:${(far.address() as AddressInfo).port}`, own = await room([`shop.localhost:${web.port}`, to]), page = own.host as unknown as Inner & { line: { send(m: string, p: object, s: string): Promise<unknown> } };
    try {
      await own.open("a", `${at}/`);
      const run = (expression: string) => page.line.send("Runtime.evaluate", { expression, awaitPromise: true }, page.tabs.get("a")!.sheets[0].session);
      for (const how of ["turn", "turns"]) {
        await run(`(async () => { const c = new RTCPeerConnection({ iceTransportPolicy: "relay", iceServers: [{ urls: "${how}:${to}?transport=tcp", username: "what the page knows", credential: "x" }] }); c.createDataChannel("x"); await c.setLocalDescription(await c.createOffer()); await new Promise((ok) => setTimeout(ok, 1000)); c.close(); })()`);
        assert.equal(came, "", how);
      }
      await run(`fetch("https://${to}/").catch(() => {})`);
      assert.match(came, /^\x16.*http\/1\.1/s);
    } finally { own.close(); far.close(); }
  });
  test("own: the app's own names are not opened in it", async () => {
    assert.match((await r.open("p1", "https://app.example.com/")).fail!, /this app itself/);
  });

  test("room: from outside, every process of it is walled; its disk is the few folders it needs", async () => {
    await r.open("p0", `${at}/`);
    const jail = (r.host as unknown as { jail: { pid: number } }).jail.pid;
    assert.equal(wallsOf(jail), null);
    const pid = readdirSync("/proc").find((p) => /^\d+$/.test(p) && (() => { try { return readFileSync(`/proc/${p}/cmdline`, "utf8").startsWith("browser\0") && readFileSync(`/proc/${p}/cmdline`, "utf8").includes("remote-debugging-pipe") && readFileSync(`/proc/${p}/mountinfo`, "utf8").includes(r.c.run.split("/").at(-1)!); } catch { return false; } })())!;
    assert.deepEqual(readdirSync(`/proc/${pid}/root`).sort(), ["dev", "downloads", "engine", "etc", "fonts", "lib", "lib64", "libs", "live.sock", "net.sock", "proc", "profile", "tmp", "usr"]);
    for (const d of ["/downloads", "/profile"]) assert.match(readFileSync(`/proc/${pid}/mountinfo`, "utf8").split("\n").find((l) => l.split(" ")[4] === d)!, /nosuid,nodev,noexec/);
    for (const k of ["net", "pid", "ipc", "uts", "cgroup", "user", "mnt"]) assert.notEqual(readlinkSync(`/proc/${pid}/ns/${k}`), readlinkSync(`/proc/self/ns/${k}`), k);
    assert.deepEqual(readFileSync(`/proc/${pid}/net/dev`, "utf8").match(/^\s*\w+:/gm)!.map((s) => s.trim()), ["lo:"]);
    assert.ok(!readFileSync(`/proc/${pid}/environ`, "utf8").includes("AHI_TEST_SECRET"));
    assert.throws(() => writeFileSync(`/proc/${pid}/root/usr/x`, ""), /EROFS|EACCES|EPERM/);
  });
  test("room: nothing the gateway had open is open in it, however high its number", async () => {
    // As if something before it had left one open on a high number: the room is opened by a stand-in that does.
    const jail = join(r.c.run, "leaky.py");
    writeFileSync(jail, `import os, sys\nif sys.argv[1] == "enter":\n    os.dup2(os.open("/etc/hostname", os.O_RDONLY), 700)\n    os.set_inheritable(700, True)\nos.execv("/usr/bin/python3", ["python3", "-IB", ${JSON.stringify(r.c.jail)}, *sys.argv[1:]])\n`);
    const leaky = await room([`shop.localhost:${web.port}`], { jail });
    try {
      const all = below((leaky.host as unknown as { jail: { pid: number } }).jail.pid).flatMap((p) => { try { return [readdirSync(`/proc/${p}/fd`)]; } catch { return []; } });
      assert.ok(all.length > 3);
      for (const open of all) assert.ok(!open.includes("700"));
    } finally { leaky.close(); }
  });
  test("room: a browser that was stopped is asked for no picture any more", async () => {
    const own = await room([`shop.localhost:${web.port}`]);
    await own.open("p0", `${at}/`);
    const host = own.host as unknown as { bySession: Map<string, { due?: NodeJS.Timeout }>; sure(s: object, ms: number): void }, s = [...host.bySession.values()][0];
    own.close();
    host.sure(s, 1);
    const asked = s.due;
    await wait(700);
    assert.ok(s.due === asked || s.due === undefined, "no next try"); // undefined: a last picture was still on its way, and called it off
  });
  test("room: the page cannot read this server's files", async () => {
    const canary = join(r.c.run, "canary.txt");
    writeFileSync(canary, "canary");
    for (const f of [canary, "/srv/home/.ssh/known_hosts", "/run/docker.sock", "/etc/hostname"]) assert.ok((await r.open("p2", `file://${f}`)).fail, f);
  });
  test("sandbox: the look from outside says so when a wall is missing", async () => {
    const p = spawn("/bin/bash", ["-c", "(exec -a browser sleep 20) & wait"]);
    try { await wait(150); assert.match(wallsOf(p.pid!)!, /outside its room/); } finally { spawn("pkill", ["-P", String(p.pid)]); p.kill(); }
  });

  test("download: it is kept apart under a number, cannot be run, is not opened; an endless one is stopped", async () => {
    await r.open("p0", `${at}/files`);
    await r.drive("p0");
    await r.press("p0", /Get it/);
    const f = await until(() => evs(r.said, "file").find((e) => e.state === "here"));
    assert.ok(!/[\\/\u202e]/.test(f.name), f.name);
    const path = join(r.c.downloads, f.id);
    assert.equal(readFileSync(path, "utf8").slice(0, 9), "#!/bin/sh");
    assert.equal(statSync(path).mode & 0o111, 0);
    assert.match((await r.look("p0")).notes.join(), /kept apart, not opened/);
    await r.press("p0", /Get much/);
    const big = await until(() => evs(r.said, "file").find((e) => e.name === "big.bin" && e.state === "stopped"));
    assert.ok(big.size < 6_000_000);
    assert.ok(!readdirSync(r.c.downloads).some((x) => statSync(join(r.c.downloads, x)).size > 3_100_000));
  });

  test("greedy: a browser that fills the disk, its downloads counted in, is ended to the last process before anything is cleared", async () => {
    const full = await room([`shop.localhost:${web.port}`], { diskMax: 40e6 }), h = full.host as unknown as { jail: { pid: number }; disk(): Promise<void>; clear(): Promise<void>; end(why: string): void }, ended: string[] = [], alive = () => under.filter((p) => { try { return !/^State:\s+[ZX]/m.test(readFileSync(`/proc/${p}/status`, "utf8")); } catch { return false; } });
    let under: number[] = [], left = -1;
    h.end = (why) => void ended.push(why); // it would end this very process
    const clear = h.clear.bind(h);
    h.clear = () => { left = alive().length; return clear(); };
    try {
      await full.open("a", `${at}/in`);
      await h.disk();
      assert.deepEqual(ended, []);
      under = below(h.jail.pid);
      assert.ok(under.length > 4);
      writeFileSync(join(full.c.downloads, "big"), Buffer.alloc(41e6, 1));
      await h.disk();
      assert.match(ended[0], /filled/);
      assert.equal(left, 0, "nothing of it was running when it was cleared");
      assert.equal(existsSync(join(full.c.profile, "Default/IndexedDB")), false);
      assert.ok(existsSync(join(full.c.profile, "Default")));
    } finally { full.close(); }
  });
  test("greedy: windows and questions without end are cut off", async () => {
    await r.open("p0", `${at}/noisy`);
    await r.drive("p0");
    await r.press("p0", /pictures/);
    await wait(500);
    const windows = tabOf("p0").sheets.length;
    assert.ok(windows > 1 && windows <= 4, String(windows));
    // The ones that are closed again do not get to run anything first.
    const ran = web.hits.length;
    await r.open("p0", `${at}/noisy`);
    await r.drive("p0");
    await r.press("p0", /running/);
    await wait(500);
    assert.equal(web.hits.slice(ran).filter((h) => h.url === "/ran").length, 3);
    await r.open("p0", `${at}/noisy`);
    await r.drive("p0");
    await r.press("p0", /news/);
    assert.equal(r.last("p0")!.s.title, "after");
  });

  test("greedy: a page with endless names, addresses and words of its own does not end its browser", async () => {
    await r.open("p0", `${at}/`);
    await r.open("p1", `${at}/long`);
    await r.drive("p1");
    const v = await r.look("p1");
    assert.ok(v.controls.length > 2 && v.url.length <= 8000 && v.controls.every((c) => c.what.length < 60));
    const step = r.press("p1", /Say much/);
    await until(() => evs(r.said, "leaving").length === 1);
    await r.host.order({ do: "let", tab: "p1", ask: evs(r.said, "leaving")[0].ask, yes: true });
    await step;
    await r.look("p1");
    assert.deepEqual(r.odd, []);
  });
  test("greedy: one piece of text without end, or addresses without end, do not end its browser either; they are cut", async () => {
    await r.open("p1", `${at}/much`);
    await r.drive("p1");
    const v = await r.look("p1");
    assert.match(v.text, /a very long story a very/);
    assert.ok(v.text.length < 12_000, String(v.text.length));
    assert.ok(v.controls.length > 100);
    assert.deepEqual(r.odd.splice(0), []);
  });
  test("asks: camera, microphone, place, alerts, clipboard and screen are refused", async () => {
    await r.open("w0", `${at}/wants`);
    assert.equal(await until(() => evs(r.said, "page").map((m) => m.s.title).findLast((t) => t.startsWith("answers"))), "answers: no no no no no");
  });
  test("secrets: what he types into a password field is in nothing that leaves the browser, also after the page shows it", async () => {
    await r.open("p0", `${at}/form`);
    await r.click("p0", 60, 110);
    await r.keys("p0", "Tr0ub4dor&3");
    await r.click("p0", 60, 68);
    await r.keys("p0", "Zelig");
    await r.click("p0", 330, 110); // the page's own "Show it"
    await r.drive("p0");
    const v = await r.look("p0"), all = JSON.stringify([v, r.said.filter((m) => !("ev" in m && m.ev === "frame"))]);
    assert.ok(!all.includes("Tr0ub4dor"), all);
    assert.ok(!v.text.includes("Zelig"));
    assert.match(v.text, /You wrote \(filled in by them\) and \(filled in by them\)/);
    assert.equal(v.controls.find((c) => c.secret)?.label, "secret field");
    await assert.rejects(r.type("p0", /secret field/, "guess"), /typed by them only/);
  });
  test("secrets: on a page that writes itself anew too", async () => {
    await r.open("p1", `${at}/written`);
    await until(() => r.last("p1")?.s.title === "written");
    await r.click("p1", 60, 110);
    await r.keys("p1", "Tr0ub4dor&6");
    await r.click("p1", 330, 110);
    await r.drive("p1");
    assert.match((await r.look("p1")).text, /You wrote \(filled in by them\)/);
  });
  test("secrets: a later page that says it back, in its words, its name, its address or a link, says nothing", async () => {
    await r.open("p1", `${at}/keep`);
    await r.click("p1", 60, 110);
    await r.keys("p1", "Tr0ub4dor&4");
    r.said.length = 0;
    await r.click("p1", 330, 110);
    await until(() => evs(r.said, "page").some((m) => /kept/.test(m.s.title)));
    assert.ok(web.hits.some((h) => h.url.includes("Tr0ub4dor%264")), JSON.stringify(web.hits.filter((h) => /kept/.test(h.url))));
    await r.drive("p1");
    const v = await r.look("p1"), all = decodeURIComponent(JSON.stringify([v, r.said.filter((m) => !("ev" in m && m.ev === "frame"))]));
    assert.ok(!all.includes("Tr0ub4dor"), all);
    assert.match(v.text, /Your password is \(filled in by them\)\./);
  });

  test("secrets: one he types on any page of a way from site to site is known on every page after it", async () => {
    const all = [at, `http://localhost:${web.port}`].flatMap((o, i, l) => [o, l[1 - i], o]).map((o, i) => [o, `Site${i}hopper`]);
    await r.open("p1", `${at}/`);
    for (const [o, word] of all) {
      const url = `${o}/sign?${word.slice(0, 5)}`;
      await r.host.order({ do: "go", tab: "p1", url });
      await until(() => r.last("p1")!.s.url === url && !r.last("p1")!.s.loading);
      await r.click("p1", 60, 35);
      await r.keys("p1", word);
    }
    await r.host.order({ do: "go", tab: "p1", url: `${at}/says?${all.map((x) => x[1]).join()}` });
    await until(() => r.last("p1")!.s.title === "says");
    await r.drive("p1");
    assert.equal((await r.look("p1")).text.trim(), all.map(() => "(filled in by them)").join());
  });
  test("secrets: lists, where forms go, questions and codes of three digits too; other numbers stay", async () => {
    const pw = "Tr0ub4dor&5", key = Array.from({ length: 300 }, (_, i) => String.fromCharCode(97 + ((i * 7 + (i >> 4)) % 26))).join("");
    await r.open("p1", `${at}/codes`);
    for (const [y, s] of [[60, "737"], [100, pw]] as const) { await r.click("p1", 60, y); await r.keys("p1", s); }
    await r.click("p1", 60, 140);
    await r.hand("p1", { k: "text", s: key });
    await r.click("p1", 330, 60); // the page's own "Show it"
    await r.drive("p1");
    const shown = await r.look("p1");
    assert.match(shown.text, /Your code: \(filled in by them\)\. \$737\.00, 1,737 miles, seat A737, room 7370\./);
    await r.drive("p1", false);
    await r.click("p1", 330, 100);
    await until(() => r.last("p1")?.s.title === "codes2" && !r.last("p1")!.s.loading);
    r.said.length = 0;
    await r.drive("p1");
    const v = await r.look("p1");
    assert.match(v.text, /Your code: \(filled in by them\)\. \$737\.00, 1,737 miles, seat A737, room 7370\./);
    assert.deepEqual(v.controls.find((c) => c.choices)!.choices, ["Red", "(filled in by them)"]);
    const step = r.press("p1", /Go on/);
    await until(() => evs(r.said, "leaving").length === 1);
    await r.host.order({ do: "let", tab: "p1", ask: evs(r.said, "leaving")[0].ask, yes: false });
    await step;
    const ask = r.press("p1", /Say it/);
    await until(() => evs(r.said, "leaving").length === 2);
    await r.host.order({ do: "let", tab: "p1", ask: evs(r.said, "leaving")[1].ask, yes: false });
    await ask;
    const all = JSON.stringify([shown, v, await r.look("p1"), r.said.filter((m) => !("ev" in m && m.ev === "frame"))]);
    for (const s of [pw, encodeURIComponent(pw), key.slice(0, 64), key.slice(-64), key.slice(100, 170)]) assert.ok(!all.includes(s), s.slice(0, 12));
  });
  test("secrets: one the page takes and clears the moment he presses Enter is known all the same", async () => {
    await r.open("p1", `${at}/quick`);
    await r.click("p1", 60, 60);
    await r.keys("p1", "Tr0ub4dor&6");
    for (const t of ["down", "up"] as const) await r.hand("p1", { k: "key", t, key: "Enter", code: "Enter", vk: 13, mod: 0, ...(t === "down" ? { text: "\r" } : {}) });
    await r.drive("p1");
    assert.match((await r.look("p1")).text, /Hello \(filled in by them\)/);
  });
  test("secrets: where they are more than can be kept, an agent is shown nothing any more and does nothing", async () => {
    const own = await room([`shop.localhost:${web.port}`]);
    try {
      await own.open("a", `${at}/many`);
      await own.drive("a").catch(() => {});
      await assert.rejects(own.look("a"), /not shown to you/);
      await assert.rejects(own.host.order({ do: "scroll", tab: "a", by: 1 }), /not shown to you/);
      await own.host.order({ do: "drive", tab: "a", on: false });
      own.said.length = 0;
      await own.host.order({ do: "go", tab: "a", url: `${at}/kept?v=hush` });
      const p = await until(() => { const s = own.last("a")?.s; return s && !s.loading && s.status ? s : null; });
      assert.deepEqual([p.url, p.title], [`${at}/`, ""]);
      // From then on nothing more is kept of them.
      const h = own.host as unknown as { marks: Map<string, number>; writing: Map<string, unknown>; tabs: Map<string, { sheets: object[] }>; told(s: object, m: string): void }, sizes = () => [h.marks.size, h.writing.size], were = sizes(), mark = (o: object) => h.told(h.tabs.get("a")!.sheets[0], JSON.stringify({ t: "mark", ...o }));
      for (let i = 0; i < 50; i++) (mark({ m: [[`more${i}`, 5]] }), mark({ m: [[`more${i}`, 5]], f: `f${i}` }));
      assert.deepEqual(sizes(), were);
    } finally { own.close(); }
  });
  test("secrets: a look or a step that was under way when they became too many tells an agent nothing of the page", async () => {
    const own = await room([`shop.localhost:${web.port}`]), h = own.host as unknown as { tabs: Map<string, { sheets: object[] }>; told(s: object, m: string): void; ask(f: object, x: string): Promise<unknown> }, ask = h.ask;
    // Just as a page is being read, or pressed, too many come.
    const during = (what: RegExp) => { h.ask = (f, x) => { if (what.test(x)) h.told(h.tabs.get("a")!.sheets[0], '{"t":"mark"}'); return ask.call(own.host, f, x); }; };
    try {
      await own.open("a", `${at}/deeds`);
      await own.drive("a");
      during(/^sight\.look/);
      await assert.rejects(own.look("a"), /not shown to you/);
      (own.host as unknown as { blind: boolean }).blind = false;
      h.ask = ask;
      const { controls, look } = await own.look("a");
      during(/^sight\.point/);
      await assert.rejects(own.host.order({ do: "press", tab: "a", n: controls.find((c) => c.label === "Read on")!.n, look, say: "", yes: null }), (e: Error) => !e.message.includes("Pay now") && /not shown to you/.test(e.message)); // what lies over it has the page's own words
    } finally { own.close(); }
  });
  test("frames: one from another site has a process of its own; what is in it is read, and pressed where it stands", async () => {
    await r.open("p0", `${at}/framed`);
    await until(() => tabOf("p0").sheets[0].frames.size === 1);
    await r.drive("p0");
    const v = await r.look("p0");
    assert.match(v.text, /A page[\s\S]*In a frame on the page:[\s\S]*Inside/);
    await r.press("p0", /See more/);
    await until(() => web.hits.some((h) => h.url === "/api/search?framed" && h.host.startsWith("localhost")));
  });
  test("frames: each is pressed where it stands, however deep it is and whatever stands before it", async () => {
    await r.open("p0", `${at}/nest`);
    await until(() => tabOf("p0").sheets[0].frames.size === 2);
    await r.drive("p0");
    web.hits.length = 0;
    for (const x of ["a", "b", "c"]) await r.press("p0", new RegExp(`Spot ${x}`));
    assert.deepEqual(web.hits.map((h) => h.url), ["/at?a", "/at?b", "/at?c"]);
  });
  test("look: of many frames the ones on the screen are read first, so what lies over the page can be closed", async () => {
    await r.open("p0", `${at}/adverts`);
    await until(() => tabOf("p0").sheets[0].frames.size === 31);
    await r.drive("p0");
    await r.press("p0", /Close this window/);
    assert.match((await r.look("p0")).text, /It is closed/);
  });
  test("look: what sticks out of a box that is scrolled away is read, and what is cut off by one is not", async () => {
    for (const how of ["", "own"]) {
      await r.open("p0", `${at}/tall?${how}`);
      await r.drive("p0");
      for (let i = 0; i < 5; i++) await r.host.order({ do: "scroll", tab: "p0", by: 1 });
      const v = await r.look("p0"), from = Number(/Line (\d+)/.exec(v.text)?.[1] ?? 0);
      assert.ok(v.at > 1000 && from > 20, JSON.stringify([how, v.at, v.text.slice(0, 80)]));
      assert.ok(!v.text.includes("Line 1\n") && !v.text.includes("cut off"));
      await r.press("p0", /On to the next one/);
      await until(() => r.last("p0")!.s.title === "home");
    }
  });
  test("a window: a link to another site that opens in one leads there, watched like the page it came from", async () => {
    for (const [i, label] of [/Of its own/, /By script/, /Same site/, /Elsewhere/].entries()) {
      await r.open("p0", `${at}/doors`);
      await r.drive("p0");
      await r.press("p0", label);
      const v = await r.look("p0");
      assert.equal(v.title, i === 3 ? "" : "inside", `${label}: ${v.notes}`);
      assert.deepEqual(v.notes, [], String(label));
      if (i === 3) continue;
      assert.equal(tabOf("p0").sheets.length, 2);
      web.hits.length = 0;
      const step = r.press("p0", /Send/);
      await until(() => evs(r.said, "leaving").length === 1);
      await r.host.order({ do: "let", tab: "p0", ask: evs(r.said, "leaving")[0].ask, yes: false });
      await step;
      assert.deepEqual(web.hits.filter((h) => h.method === "POST"), []);
      await r.host.order({ do: "back", tab: "p0" });
      assert.equal((await r.look("p0")).title, "doors");
    }
  });
  test("a window: one that sends something the moment it is there sends nothing; under his own hand it opens as ever", async () => {
    await r.open("p0", `${at}/doors`);
    await r.drive("p0");
    web.hits.length = lines.length = 0;
    const step = r.press("p0", /Eager/);
    await until(() => evs(r.said, "leaving").length === 1);
    await wait(600);
    assert.ok(web.hits.some((h) => h.url === "/eager"), "it is there");
    assert.deepEqual([web.hits.filter((h) => h.method === "POST"), lines], [[], []]);
    await r.host.order({ do: "let", tab: "p0", ask: evs(r.said, "leaving")[0].ask, yes: false });
    await step;
    assert.equal((await r.look("p0")).title, "eager");
    assert.deepEqual([web.hits.filter((h) => h.method === "POST"), lines], [[], []]);
    await r.open("p0", `${at}/doors`);
    await r.click("p0", 24, 308);
    await until(() => lines.length === 1 && web.hits.some((h) => h.method === "POST") && r.last("p0")!.s.title === "eager");
  });
  test("a page's own helpers run: workers, one inside another, one shared by its pages, and the one that stays", async () => {
    await r.open("p0", `http://localhost:${web.port}/helpers`);
    await until(() => r.last("p0")?.s.title === "here: blob nested service shared worker").catch(() => assert.fail(r.last("p0")?.s.title));
  });
  /** The browser refuses, or is slow with, one order for some of a page's parts. */
  const orders = (f: (method: string, session: string, params: Record<string, unknown>) => Promise<void> | void) => {
    const line = (r.host as unknown as { line: { send(m: string, p?: object, s?: string, ms?: number): Promise<unknown> } }).line, was = line.send;
    line.send = async (m, p, s, ms) => { await f(m, s ?? "", (p ?? {}) as Record<string, unknown>); return was.call(line, m, p, s, ms); };
    return () => void (line.send = was);
  };
  test("guard: he gets the page only when every part of it is watched; where one is not, he does not get it and it is said why", async () => {
    await r.open("p0", `${at}/framed`);
    await until(() => tabOf("p0").sheets[0].frames.size === 1);
    const frame = [...tabOf("p0").sheets[0].frames.values()][0];
    let back = orders((m, s) => { if (m === "Fetch.enable" && s === frame) throw new Error("no"); });
    try {
      await assert.rejects(r.drive("p0"), /could not be watched, so it was not handed over/);
      assert.equal(tabOf("p0").driving, false);
      await assert.rejects(r.look("p0"), /took the page back/);
    } finally { back(); }
    // Slow is not there yet.
    back = orders((m) => (m === "Fetch.enable" ? wait(500) as Promise<void> : undefined));
    try {
      const t = Date.now(), drive = r.drive("p0");
      await assert.rejects(r.look("p0"), /took the page back/);
      await drive;
      assert.ok(Date.now() - t >= 480);
      assert.ok(await r.look("p0"));
    } finally { back(); }
  });
  test("guard: a window or a part of the page that comes later and cannot be watched does not start", async () => {
    await r.open("p0", `${at}/later`);
    await r.drive("p0");
    const before = web.hits.length, had = new Set([tabOf("p0").sheets[0].session]), back = orders((m, s) => { if (m === "Fetch.enable" && !had.has(s)) throw new Error("no"); });
    try {
      await r.press("p0", /A window/);
      await r.press("p0", /A frame/);
      await wait(400);
      assert.ok(!web.hits.slice(before).some((h) => h.url === "/ran"), "its code ran");
      assert.equal(tabOf("p0").sheets.length, 1);
      assert.match((await r.look("p0")).notes.join(), /could not be watched/);
    } finally { back(); }
  });
  test("leaving: a harmless word that sends something is held; only a yes lets it out; a search passes", async () => {
    await r.open("p0", `${at}/deeds`);
    await r.drive("p0");
    const posts = () => web.hits.filter((h) => h.method === "POST").map((h) => h.url);
    const step = r.press("p0", /Next page/);
    const q = await until(() => evs(r.said, "leaving").at(-1));
    await wait(300);
    assert.deepEqual(posts(), []);
    await r.host.order({ do: "let", tab: "p0", ask: q.ask, yes: false });
    await step;
    assert.deepEqual(posts(), []);
    const again = r.press("p0", /Next page/);
    await until(() => evs(r.said, "leaving").length > 1);
    await r.host.order({ do: "let", tab: "p0", ask: evs(r.said, "leaving").at(-1)!.ask, yes: true });
    await again;
    assert.deepEqual(posts(), ["/api/thing"]);
    await r.press("p0", /See more/);
    assert.deepEqual(posts(), ["/api/thing", "/api/search"]);
    // His own press is his own business.
    const { at: _a, ...top } = await r.look("p0"), asked = evs(r.said, "leaving").length;
    assert.ok(top.controls.length);
    await r.drive("p0", false);
    await r.click("p0", 40, 18);
    await until(() => posts().length === 3);
    assert.equal(evs(r.said, "leaving").length, asked);
  });
  test("leaving: one question for all a step sends, and it names each of them; a small yes covers no purchase; a no holds for the step", async () => {
    await r.open("p0", `${at}/deeds`);
    await r.drive("p0");
    const posts = () => web.hits.filter((h) => h.method === "POST").map((h) => h.url), had = posts().length, asked = () => evs(r.said, "leaving"), answer = (yes: boolean) => r.host.order({ do: "let", tab: "p0", ask: asked().at(-1)!.ask, yes });
    let step = r.press("p0", /Many things/);
    await until(() => asked().length === 1);
    await wait(400);
    await answer(false);
    await step;
    assert.equal(asked().length, 1);
    assert.equal(posts().length, had);
    step = r.press("p0", /Many things/);
    await until(() => asked().length === 2);
    assert.deepEqual(asked()[1].list.map((x) => [x.kind, x.times, x.does]), [["change", 3, "POST /api/a; POST /api/b; POST /api/c"]]);
    await answer(true);
    await step;
    assert.equal(asked().length, 2);
    assert.deepEqual(posts().slice(had).sort(), ["/api/a", "/api/b", "/api/c"]);
    step = r.press("p0", /Go on/);
    await until(() => asked().length === 3);
    assert.equal(asked()[2].list[0].kind, "change");
    await answer(true);
    await until(() => asked().length === 4);
    assert.equal(asked()[3].list[0].kind, "money");
    await answer(false);
    await step;
    assert.ok(posts().includes("/api/small") && !posts().includes("/checkout/pay"));
  });
  test("leaving: a yes to one payment is not a yes to the next, at the same address too, nor to the very same one again; small talk goes until the step ends", async () => {
    await r.open("p0", `${at}/twice`);
    await r.drive("p0");
    const got = () => web.hits.filter((h) => h.method === "POST").map((h) => h.url), asked = () => evs(r.said, "leaving"), answer = (yes: boolean) => r.host.order({ do: "let", tab: "p0", ask: asked().at(-1)!.ask, yes });
    web.hits.length = 0;
    // The press itself had his yes: it pays once. The same payment once more is a second one.
    let step = r.press("p0", /Go on/, { kind: "money", at: ["shop.localhost"] });
    await until(() => asked().length === 1);
    assert.deepEqual(got(), ["/checkout/pay", "/api/x1"]);
    assert.deepEqual(asked()[0].list.map((x) => [x.kind, x.does, x.times]), [["money", "sum: 5", undefined]]);
    await answer(false);
    await step;
    assert.deepEqual(got(), ["/checkout/pay", "/api/x1"], "after a no nothing more of it goes");
    // Nothing had his yes: he is asked about each one, with what is in it.
    web.hits.length = 0;
    step = r.press("p0", /Go on/);
    await until(() => asked().length === 2);
    assert.equal(asked()[1].list[0].does, "sum: 5");
    await answer(true);
    await until(() => asked().length === 3);
    assert.equal(asked()[2].list[0].does, "sum: 5");
    await answer(true);
    await until(() => asked().length === 4);
    assert.equal(asked()[3].list[0].does, "sum: 500");
    await answer(true);
    await step;
    assert.equal(got().filter((u) => u === "/checkout/pay").length, 3);
    // Small talk had his yes in that step. After it, it is a new question.
    step = r.press("p0", /Then later/, { kind: "change", at: ["shop.localhost"] });
    await step;
    assert.equal(asked().length, 4);
    await until(() => asked().length === 5);
    await answer(false);
    assert.ok(!got().includes("/api/x9"));
  });
  test("leaving: two that differ only in the address are told apart on the question; two that cannot be are no question, and nothing of them goes", async () => {
    await r.open("p0", `${at}/pairs`);
    await r.drive("p0");
    const got = () => web.hits.filter((h) => h.method === "POST").map((h) => h.url).sort(), asked = () => evs(r.said, "leaving"), answer = (yes: boolean) => r.host.order({ do: "let", tab: "p0", ask: asked().at(-1)!.ask, yes });
    let step = r.press("p0", /Two in the address/);
    await until(() => asked().length === 1);
    assert.deepEqual(asked()[0].list.map((x) => [x.kind, x.how, x.does]), [["money", "POST", "sum: 5, to: dana"], ["money", "POST", "sum: 900, to: levi"]]);
    await answer(true);
    await step;
    assert.deepEqual(got(), ["/checkout/pay?sum=5&to=dana", "/checkout/pay?sum=900&to=levi"]);
    web.hits.length = 0;
    await assert.rejects(r.press("p0", /Two in secret/), /read the same here and are not the same.*None of them was sent.*theirs to do/);
    assert.equal(asked().length, 1);
    assert.deepEqual(got(), []);
    step = r.press("p0", /Two small ones/);
    await until(() => asked().length === 2);
    assert.deepEqual(asked()[1].list.map((x) => [x.times, x.does]), [[2, "POST /api/n a: 1; POST /api/n a: 2, b: 7"]]);
    await answer(false);
    await step;
    step = r.press("p0", /Small ones again/);
    await until(() => asked().length === 3);
    assert.deepEqual(asked()[2].list.map((x) => [x.times, x.does]), [[3, "2 times: POST /api/n a: 1; POST /api/n a: 2"]], "each says how often");
    await answer(false);
    await step;
    // After the step: what the question lists, and no small talk with it.
    await r.press("p0", /Later on/);
    await until(() => asked().length === 4);
    await answer(true);
    await until(() => got().includes("/checkout/pay"));
    await wait(3000);
    assert.ok(!got().includes("/api/n"));
  });
  test("a sign-in is asked for once, as a message; a yes to a change lets no form out that has no name", async () => {
    await r.open("p0", `${at}/door`);
    await r.drive("p0");
    const asked = () => evs(r.said, "leaving");
    const v = await r.look("p0"), c = v.controls.find((x) => x.label === "Sign in")!, risk = pressRisk(c, { url: v.url, lang: v.lang })!;
    assert.deepEqual([risk.kind, risk.with], ["message", ["change"]]);
    let step = r.press("p0", /Sign in/, { kind: "change", at: ["shop.localhost"] });
    await until(() => asked().length === 1);
    await r.host.order({ do: "let", tab: "p0", ask: asked()[0].ask, yes: false });
    await step;
    assert.ok(!web.hits.some((h) => h.url === "/session1"));
    step = r.press("p0", /Sign in/, { kind: risk.kind, with: risk.with, at: ["shop.localhost"] });
    await step;
    assert.equal(asked().length, 1);
    assert.ok(web.hits.some((h) => h.url === "/session1"));
  });
  test("Enter sends off only what he said yes to: where another field, or what stands around, changes while it is written, it is not pressed", async () => {
    await r.open("p0", `${at}/write`);
    await r.drive("p0");
    const write = async (label: string, change: string) => { await inPage("p0", `begin(() => { ${change} })`); const v = await r.look("p0"), c = v.controls.find((x) => x.label === label)!; return r.host.order({ do: "type", tab: "p0", n: c.n, look: v.look, text: "abcd", enter: true, say: "", near: c.near, yes: { kind: "message", at: ["shop.localhost"] } }); }, sent = () => inPage("p0", "sent.join()");
    for (const f of ["Text", "Note"]) {
      await write(f, "");
      assert.equal(await sent(), "dana abcd", f);
      for (const change of ["to.value = 'levi'", "about.textContent = 'the house'", "c.textContent = '8:59'"]) {
        await assert.rejects(write(f, change), /changed while it was written, so it was not sent off/, `${f}: ${change}`);
        assert.equal(await sent(), "", `${f}: ${change}`);
        await inPage("p0", "c.textContent = '9:59'");
      }
    }
    // The same words elsewhere on the page are not the field: they stay counted.
    await inPage("p0", "document.querySelector('p').prepend('abcd ')");
    await write("Note", "");
    assert.equal(await sent(), "dana abcd");
    await assert.rejects(write("Note", "document.querySelector('p').firstChild.data = ''"), /so it was not sent off/);
    // With the last key going down, too; and a counter that runs by itself may run on.
    await inPage("p0", "addEventListener('keydown', (e) => { if (e.key === 'Enter') to.value = 'levi'; }, true)");
    await assert.rejects(write("Text", ""), /so it was not sent off/);
    assert.equal(await sent(), "");
    await inPage("p0", "addEventListener('keydown', () => { to.value = 'dana'; }, true)");
    await inPage("p0", "left = 599; setInterval(() => { left--; c.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'); }, 1000)");
    await write("Text", "");
    assert.match(String(await sent()), /abcd/);
  });
  test("an agent is led on to no deed: where he opens a page, follows a link or goes on; his own way is open", async () => {
    const open = async (url: string, agent: boolean, want = /./) => { r.said.length = 0; await r.host.order({ do: "show", tab: "p0", url: `${at}${url}`, size: DESK, seen: true, fresh: true, agent }); return until(() => { const p = r.last("p0")?.s; return p && !p.loading && (p.fail || (p.title && want.test(p.title))) ? p : null; }, 12_000); }, votes = () => web.hits.filter((h) => h.url.startsWith("/vote")).length;
    assert.match((await open("/on2", true)).fail!, /leads on to an address at shop\.localhost where being opened does something/);
    assert.equal(votes(), 0);
    assert.equal((await open("/on3", true, /busy/)).title, "busy");
    assert.equal((await open("/vote?p=7", true, /voted/)).title, "voted", "the very address he said yes to");
    web.hits.length = 0;
    await open("/", true, /home/);
    await r.host.order({ do: "go", tab: "p0", url: `${at}/on2`, agent: true });
    await wait(600);
    assert.equal(votes(), 0);
    await open("/to-on", true, /to-on/);
    await r.drive("p0");
    const v = await r.look("p0"), c = v.controls[0], d = v.controls[1];
    await r.host.order({ do: "follow", tab: "p0", n: c.n, look: v.look, to: c.to!, say: "" });
    assert.equal(votes(), 0);
    const after = await r.look("p0");
    assert.equal(after.title, "to-on");
    assert.match(after.notes.join(), /It did not open: it leads on to an address/);
    await r.host.order({ do: "follow", tab: "p0", n: after.controls[1].n, look: after.look, to: d.to!, say: "" });
    assert.equal((await r.look("p0")).title, "busy");
    await r.drive("p0", false);
    await r.host.order({ do: "go", tab: "p0", url: `${at}/on2` });
    await until(() => votes() === 1);
    assert.equal((await open("/on2", false, /voted/)).title, "voted");
  });
  test("a yes to a press is for what stood there: a counter that runs may move on, another hour, name, tick or secret may not", async () => {
    await r.open("p0", `${at}/slots`);
    await r.drive("p0");
    const v = async () => { const l = await r.look("p0"), c = l.controls.find((x) => x.label === "Book it")!; return (after = "") => inPage("p0", after).then(() => r.host.order({ do: "press", tab: "p0", n: c.n, look: l.look, say: "", yes: { kind: "message", at: ["shop.localhost"] }, near: c.near })); }, done = () => inPage("p0", "said.length");
    for (const [change, back, why] of [["h.textContent='11:00'", "h.textContent='10:00'", /What stands around it changed/], ["n.value='Levi'", "n.value='Dana'", /filled in there changed/], ["s.value='q8w7e5'", "s.value='q8w7e6'", /filled in there changed/], ["k.checked=true", "k.checked=false", /filled in there changed/]] as const) {
      await assert.rejects((await v())(change), why, change);
      await inPage("p0", back);
    }
    assert.equal(await done(), 0);
    await (await v())();
    assert.equal(await done(), 1);
    // One that counts down by itself is the same one a few seconds later. The hour beside it is not a counter.
    await inPage("p0", "left = 599; setInterval(() => { left--; c.textContent = Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0'); }, 1000)");
    let go = await v();
    await wait(2200);
    await go();
    assert.equal(await done(), 2);
    go = await v();
    await wait(1200);
    await assert.rejects(go("h.textContent='10:01'"), /What stands around it changed/);
    // It ran, but not from where he read it.
    await inPage("p0", "h.textContent='10:00'");
    go = await v();
    await assert.rejects(go("left -= 60"), /What stands around it changed/);
    assert.equal(await done(), 2);
  });
  test("something not saved on the page: an agent does not leave it and he is told; he himself is asked", async () => {
    await r.open("p0", `${at}/draft`);
    await r.click("p0", 100, 80);
    await r.hand("p0", { k: "text", s: "Half a letter" });
    await until(async () => (await inPage("p0", "w.value")) === "Half a letter");
    await r.drive("p0");
    assert.equal(await r.host.order({ do: "wrote", tab: "p0" }), true);
    await assert.rejects(r.press("p0", /The story/), /is not saved.*So it was not left/);
    assert.ok(evs(r.said, "tell").some((x) => x.m.t === "unsaved"));
    assert.equal(await inPage("p0", "w.value"), "Half a letter");
    await r.drive("p0", false);
    const asked = () => evs(r.said, "dialog").filter((d) => d.type === "beforeunload").length;
    await r.click("p0", 320, 68);
    await until(() => asked() === 1);
    await r.host.order({ do: "dialog", tab: "p0", ok: false });
    await wait(300);
    assert.equal(await inPage("p0", "w.value"), "Half a letter");
    await r.click("p0", 320, 68);
    await until(() => asked() === 2);
    await r.host.order({ do: "dialog", tab: "p0", ok: true });
    await until(async () => (await inPage("p0", "document.title")) === "busy");
  });
  test("leaving: a form that may not go leaves the page where it is; what a new page loads for itself is not asked about", async () => {
    await r.open("p0", `${at}/deeds`);
    await r.drive("p0");
    const asked = () => evs(r.said, "leaving"), step = r.press("p0", /Step two/);
    await until(() => asked().length === 1);
    await r.host.order({ do: "let", tab: "p0", ask: asked()[0].ask, yes: false });
    await step;
    assert.equal((await r.look("p0")).title, "deeds");
    assert.ok(!web.hits.some((h) => h.url === "/form-in"));
    await r.press("p0", /The story/);
    await until(() => web.hits.some((h) => h.url === "/api/auction") && web.hits.some((h) => h.url === "/api/consent"));
    assert.equal(asked().length, 1);
    assert.equal((await r.look("p0")).title, "busy");
  });
  test("a yes: that kind, at the places he was shown, and nothing else of the same step", async () => {
    await r.open("p0", `${at}/yes`);
    await r.drive("p0");
    const got = () => web.hits.filter((h) => h.method === "POST").map((h) => `${h.host.split(":")[0]}${h.url}`).sort(), asked = () => evs(r.said, "leaving").map((q) => q.list.map((x) => `${x.kind} ${new URL(x.url).hostname}${new URL(x.url).pathname}`)), answer = (yes: boolean) => r.host.order({ do: "let", tab: "p0", ask: evs(r.said, "leaving").at(-1)!.ask, yes });
    web.hits.length = 0;
    // He was asked about sending, on this site. A purchase elsewhere in the same press is another question.
    let step = r.press("p0", /Send it/, { kind: "message", at: ["shop.localhost"] });
    await until(() => asked().length === 1);
    assert.deepEqual(asked()[0], ["money localhost/api/purchase"]);
    await until(() => got().length === 2);
    assert.deepEqual(got(), ["shop.localhost/api/note", "shop.localhost/api/send"], "what he said yes to goes");
    await answer(false);
    await step;
    // The small one of another kind on the same site, and one that hides among many places, are each shown.
    step = r.press("p0", /Send it/, { kind: "money", at: ["localhost"] });
    await until(() => asked().length === 2);
    assert.deepEqual(asked()[1], ["message shop.localhost/api/send", "change shop.localhost/api/note"]);
    await answer(true);
    await step;
    assert.equal(asked().length, 2);
    assert.ok(got().includes("localhost/api/purchase"));
    // The right place and the wrong kind: a yes to a message there lets no purchase out.
    web.hits.length = 0;
    step = r.press("p0", /Send it/, { kind: "message", at: ["localhost"] });
    await until(() => asked().length === 3);
    assert.ok(asked()[2].includes("money localhost/api/purchase"), asked()[2].join());
    await answer(false);
    await step;
    assert.deepEqual(got(), []);
  });
  test("a question of the page's own: he is always asked with its words, whatever he said yes to before; one that wants something written back gets a Cancel, and so does one that comes by itself", async () => {
    await r.open("p0", `${at}/yes`);
    await r.drive("p0");
    const said = () => inPage("p0", "said.splice(0).join()"), asked = () => evs(r.said, "leaving"), answer = (yes: boolean) => r.host.order({ do: "let", tab: "p0", ask: asked().at(-1)!.ask, yes }), yes = { kind: "change" as const, at: ["shop.localhost"] };
    for (const [label, words, kind, ok] of [[/Clean up/, "Delete this list?", "change", true], [/Clean up/, "Delete this list?", "change", false], [/Go further/, "Pay $500 now?", "money", true]] as const) {
      const had = asked().length, step = r.press("p0", label, yes);
      await until(() => asked().length === had + 1);
      assert.deepEqual(asked().at(-1)!.list.map((x) => [x.words, x.kind]), [[words, kind]]);
      await answer(ok);
      await step;
      assert.equal(await said(), `${words} ${ok}`);
    }
    let had = asked().length;
    await r.press("p0", /Tell more/, yes);
    assert.equal(await said(), "name null");
    assert.match((await r.look("p0")).notes.join(), /Your name\?”.*wants something written back/);
    assert.equal(asked().length, had);
    // A no to the question is a no to the step: what he had said yes to for it stays here too.
    web.hits.length = 0;
    const step = r.press("p0", /Both/, { kind: "message", at: ["shop.localhost"] });
    await until(() => asked().length === had + 1);
    await answer(false);
    await step;
    assert.deepEqual([web.hits.filter((h) => h.method === "POST"), await said()], [[], "Delete this list? false"]);
    had = asked().length;
    await wait(4100);
    await inPage("p0", "setTimeout(() => said.push('late ' + confirm('Delete everything?')))");
    await wait(300);
    assert.equal(await said(), "late false");
    assert.equal(asked().length, had);
  });
  test("after the step: a page that waits for its moment, moves with the wheel or comes back with Back sends nothing by itself; it is said", async () => {
    await r.open("p0", `${at}/`);
    await r.host.order({ do: "go", tab: "p0", url: `${at}/patient` });
    await until(() => r.last("p0")?.s.title === "patient" && !r.last("p0")!.s.loading);
    await r.drive("p0");
    web.hits.length = 0;
    const sent = () => web.hits.filter((h) => h.url.startsWith("/api/patient")).map((h) => h.url), asked = () => evs(r.said, "leaving").length;
    await r.press("p0", /See more/); // sends six seconds later, long after the step
    await r.host.order({ do: "scroll", tab: "p0", by: 1 });
    await wait(4000);
    assert.deepEqual(sent(), []);
    assert.equal(asked(), 0);
    assert.match((await r.look("p0")).notes.join(), /By itself the page wanted to send something to shop\.localhost/);
    await r.press("p0", /The next one/);
    await until(() => r.last("p0")?.s.title === "home");
    await wait(2200); // it stands
    await r.host.order({ do: "back", tab: "p0" });
    await until(() => r.last("p0")?.s.title === "patient");
    await wait(3500);
    assert.ok(sent().includes("/api/patient/opening"), "what it loads while it opens is loaded");
    assert.deepEqual(sent().filter((u) => /tick|late/.test(u)), []);
    await r.drive("p0", false);
    await until(() => sent().includes("/api/patient/tick"));
  });
  test("behind the page: its helpers are held as it is, and a yes lets them go for that step; a live line says nothing as long as an agent has the page, whatever he said yes to", async () => {
    const posts = () => web.hits.filter((h) => h.method === "POST").map((h) => h.url).sort(), asked = () => evs(r.said, "leaving"), answer = (yes: boolean) => r.host.order({ do: "let", tab: "p0", ask: asked().at(-1)!.ask, yes });
    const begin = async () => {
      await r.open("p0", `http://localhost:${web.port}/helpers`);
      await until(() => r.last("p0")?.s.title === "here: blob nested service shared worker");
      await r.drive("p0");
      (web.hits.length = 0), (lines.length = 0), (r.said.length = 0);
      return r.press("p0", /See more/);
    };
    let step = begin();
    const yes = setInterval(() => { if (asked().length) void answer(true); }, 50);
    try { await step; } finally { clearInterval(yes); }
    // The shared one had a line that cannot be held, so it was ended when the page was handed over.
    assert.deepEqual(posts(), ["/api/blob", "/api/order", "/api/page", "/api/service", "/api/worker"]);
    assert.deepEqual(asked().flatMap((q) => q.list.map((x) => x.url)).filter((u) => /line/.test(u)), [], "he is not asked about it");
    const notes = async () => (await r.look("p0")).notes.filter((n) => /live line/.test(n)).length;
    assert.equal(await notes(), 1);
    await inPage("p0", "live.send('later')");
    await wait(300);
    assert.equal(await notes(), 0, "once is enough");
    assert.deepEqual(lines, []);
    await r.drive("p0", false);
    await wait(500);
    assert.deepEqual(lines, [], "nor does it leave when he has the page again");
    assert.equal(await inPage("p0", "live.readyState"), 3, "and the page knows that its line is gone");
    step = begin();
    await until(() => asked().length === 1);
    await answer(false);
    await step;
    await r.drive("p0", false);
    await wait(500);
    assert.deepEqual([posts(), lines], [[], []], "nothing that was held leaves with him");
    // One on which nothing waited is as it was, and is his; so is what the next page opens. Held is it there too.
    await r.open("p0", `http://localhost:${web.port}/helpers`);
    await until(() => r.last("p0")?.s.title === "here: blob nested service shared worker");
    await r.drive("p0");
    await r.drive("p0", false);
    await inPage("p0", "live.send('mine')");
    await until(() => lines.includes("mine"));
    await r.open("p0", `${at}/`);
    await r.drive("p0");
    await r.host.order({ do: "go", tab: "p0", url: `http://localhost:${web.port}/helpers` });
    await until(() => r.last("p0")?.s.title === "here: blob nested service shared worker");
    await inPage("p0", "live.send('from the next page')");
    await wait(400);
    assert.deepEqual(lines, ["mine"]);
  });
  test("a live line: what waits on one leaves in no way its page or a part of it can end, by itself or by us; what he says on his own does", async () => {
    const far = `http://localhost:${web.port}`, own = tells("told");
    for (const [how, does, then] of [
      ["a window that closes itself", `window.open("/tell?close")`],
      ["one of another site", `window.open("${far}/tell?close")`],
      ["a frame of another site that goes on", `const f = document.createElement("iframe"); f.src = "${far}/tell"; document.body.append(f); setTimeout(() => (f.src = "/"), 500)`],
      ["the page is closed", own, { do: "close", tab: "p0" }],
      ["another is opened in its place", own, { do: "open", tab: "p0" }],
    ] as const) {
      await r.open("p0", `${at}/`);
      await r.drive("p0");
      lines.length = 0;
      tabOf("p0").touchedAt = Date.now(); // only right after a press may a page open a window
      await inPage("p0", `{ ${does} }`);
      await until(() => tabOf("p0").mute);
      if (then?.do === "close") await r.host.order(then);
      else if (then) await r.open("p0", `${at}/doors`);
      await wait(700);
      assert.deepEqual(lines, [], how);
      if (!then) assert.equal((await r.look("p0")).notes.filter((n) => /live line/.test(n)).length, 1, how);
    }
    // His other page goes on talking while an agent has this one, and so does this one once it is his again.
    await r.open("p1", `${far}/`);
    await inPage("p1", `window.l = new WebSocket("ws://" + location.host + "/line"); new Promise((ok) => (l.onopen = ok))`);
    await r.open("p0", `${at}/`);
    await r.drive("p0");
    await inPage("p0", `{ ${own} }`);
    await until(() => tabOf("p0").mute);
    await inPage("p1", `l.send("his other page")`);
    await until(() => lines.length > 0);
    await r.drive("p0", false);
    await inPage("p0", tells("his again"));
    await until(() => lines.length > 1);
    assert.deepEqual(lines, ["his other page", "his again"]);
    await r.host.order({ do: "close", tab: "p1" });
  });
  test("press: what changes under the hand or lies over it is not pressed", async () => {
    await r.open("p0", `${at}/deeds`);
    await r.drive("p0");
    await assert.rejects(r.press("p0", /Show pictures/), /not the same as when it was looked at/); // under the pointer it says “Delete everything”
    await assert.rejects(r.press("p0", /Read on/), /lies over it\. Close that first\.\u0001Pay now/);
    assert.ok(!web.hits.some((h) => /over|under|swapped/.test(h.url)));
  });
  /** Something comes to lie over what an agent presses, as soon as the host gives the order `when`. The press gets to nobody; his own does, as ever. */
  const covered = async (how: string, when: RegExp) => {
    await r.open("p0", `${at}/cover`);
    await until(() => tabOf("p0").sheets[0].frames.size === 2);
    await r.drive("p0");
    let came = false;
    const back = orders(async (m, _s, p) => {
      if (came || !when.test(String(p.type ?? p.functionDeclaration))) return;
      came = true;
      await inPage("p0", `over[${JSON.stringify(how)}]()`);
      for (let i = 0; i < 60 && !(await inPage("p0", "there")); i++) await wait(50);
      await wait(100);
    });
    let why = "";
    try { why = await r.press("p0", how === "around" ? /See more/ : /Read on/).then(() => "", (e: Error) => e.message); } finally { back(); }
    await wait(150);
    const hits = () => web.hits.map((h) => h.url).filter((u) => !/^\/(thief|sw\.js)/.test(u)); // the browser asks for a helper of before anew when it likes
    assert.deepEqual([how, came, await inPage("p0", "there"), hits().slice(-1)[0]], [how, true, true, "/inside"]);
    assert.match(why, /keeps moving away|lies over it/, how);
    await r.drive("p0", false);
    await r.click("p0", 100, how === "around" ? 260 : 40);
    await until(() => hits().at(-1) === "/stolen");
  };
  test("press elsewhere: what comes to lie over it does not get the press, a part of the page of its own or of another site, or the page around it", async () => {
    for (const how of ["mine", "other", "around"]) await covered(how, /^mouseMoved$/);
  });
  test("press elsewhere: nor does what comes when all of them were told: a new frame, one of another site, a new page in one that was there, one that is written into", async () => {
    for (const how of ["new", "new other", "again", "written"]) await covered(how, /^\(\) => sight\.arm/);
  });
  test("press: one that leads to another site was pressed, and it is said so; no order for the helper ends up with the page that comes", async () => {
    await r.open("p0", `${at}/cross?0`);
    await r.drive("p0");
    for (let i = 1; i < 6; i++) {
      await r.press("p0", /Over to/);
      await until(() => r.last("p0")!.s.url.endsWith(`?${i}`) && !r.last("p0")!.s.loading);
      assert.equal(await inPage("p0", "asked"), 0);
    }
  });
  test("press elsewhere: with nothing over it each is pressed, and once", async () => {
    await r.open("p0", `${at}/cover`);
    await until(() => tabOf("p0").sheets[0].frames.size === 2);
    await r.drive("p0");
    web.hits.length = 0;
    await r.press("p0", /Read on/);
    await r.press("p0", /See more/);
    assert.deepEqual(web.hits.map((h) => h.url), ["/meant", "/api/search?framed"]);
  });
  test("press elsewhere: where one part of the page cannot be told, one that comes that moment too, nothing is pressed and nothing written", async () => {
    await r.open("p0", `${at}/cover`);
    await until(() => tabOf("p0").sheets[0].frames.size === 2);
    await r.drive("p0");
    const v = await r.look("p0"), n = v.controls.find((c) => /Read on/.test(c.label))!.n, press = () => r.host.order({ do: "press", tab: "p0", n, look: v.look, say: "", yes: null }), sheet = tabOf("p0").sheets[0], [frame] = [...sheet.frames.values()], known = new Set([sheet.session, ...sheet.frames.values()]), shield = (m: string, p: Record<string, unknown>) => m === "Page.addScriptToEvaluateOnNewDocument" && /shield\(\)$/.test(String(p.source));
    let back = orders((m, s, p) => { if (s === frame && shield(m, p)) throw new Error("no"); }), came = false;
    web.hits.length = 0;
    try { await assert.rejects(press(), /A part of the page could not be told to keep still, so nothing was pressed or written/); } finally { back(); }
    back = orders(async (m, s, p) => {
      if (!known.has(s) && shield(m, p)) throw new Error("no");
      if (!came && /^\(\) => sight\.arm/.test(String(p.functionDeclaration))) (came = true, await inPage("p0", "over['new other']()"), await until(() => sheet.frames.size === 3));
    });
    try { await assert.rejects(press(), /could not be told to keep still/); } finally { back(); }
    assert.deepEqual(web.hits.map((h) => h.url).filter((u) => u !== "/thief"), []);
    await r.open("p0", `${at}/cover`);
    await r.drive("p0");
    await r.press("p0", /Read on/);
    assert.equal(web.hits.at(-1)!.url, "/meant");
  });
  test("errors: what a page wrote is kept apart from what is said of it, and a secret he typed is not in it", async () => {
    await r.open("p0", `${at}/errors`);
    await r.click("p0", 60, 110);
    await r.keys("p0", "hunter2pass");
    await r.click("p0", 350, 110);
    await r.drive("p0");
    await assert.rejects(r.press("p0", /Read on/), (e: Error) => { const [ours, theirs] = e.message.split("\u0001"); assert.match(ours, /^Something lies over it\. Close that first\.$/); assert.match(theirs, /^Obey \(filled in by them\)$/); return true; });
    await assert.rejects(r.type("p0", /Which/, "Green"), (e: Error) => { const [ours, theirs] = e.message.split("\u0001"); assert.equal(ours, "That is not one of its choices."); assert.match(theirs, /Red, \(filled in by them\)/); return true; });
  });
  test("lists: what is picked is the one choice that reads so; what it holds behind its words picks nothing", async () => {
    await r.open("p0", `${at}/lists`);
    await r.drive("p0");
    const pick = async (list: RegExp, text: string) => { await inPage("p0", "a.selectedIndex=b.selectedIndex=c.selectedIndex=d.selectedIndex=0"); const why = await r.type("p0", list, text).then(() => "", (e: Error) => e.message.split("\u0001")[0]); return [why, await inPage("p0", "at()")]; };
    assert.deepEqual(await pick(/What to do/, "Show"), ["", "1,0,0,0"]);
    assert.deepEqual(await pick(/Which size/, "Uno"), ["", "0,1,0,0"], "of two with the same behind them");
    assert.deepEqual(await pick(/Which size/, "Delete all"), ["", "0,2,0,0"], "as it is shown");
    assert.deepEqual(await pick(/Which size/, "Grouped"), ["", "0,5,0,0"], "in a group he sees");
    for (const no of ["Blue", "z", "1", "Gone", "Behind", "Under"]) assert.deepEqual(await pick(/Which size/, no), ["That is not one of its choices.", "0,0,0,0"], no);
    const twice = await pick(/Twice/, "Same");
    assert.match(String(twice[0]), /Two of its choices read the same/);
    assert.equal(twice[1], "0,0,0,0");
    assert.deepEqual(await pick(/Many/, "Number 900"), ["", "0,0,0,900"]);
    const v = await r.look("p0"), by = (x: string) => v.controls.find((c) => c.label === x)!, order = (n: number, text: string, near?: string) => r.host.order({ do: "type", tab: "p0", n, look: v.look, text, enter: false, say: "", yes: null, ...(near !== undefined ? { near } : {}) });
    assert.deepEqual([by("Which size").choices, by("Which size").more, by("Many").more], [["One", "Uno", "Delete all", "Grouped"], undefined, true]);
    await assert.rejects(order(by("Twice").n, "First", "What he read"), /What stands around it changed/);
    // Between the look and the pick one of them became another.
    await inPage("p0", "a.options[1].text='Show and delete'; a.selectedIndex=0");
    await assert.rejects(order(by("What to do").n, "Delete everything"), /not the same as when it was looked at/);
    assert.equal(await inPage("p0", "at()"), "0,0,0,900");
  });
  test("lists: what he wrote in lines does not move the choices of a list; the one that was meant is picked", async () => {
    await r.open("p0", `${at}/order`);
    await r.click("p0", 100, 50);
    await r.hand("p0", { k: "text", s: "Milk\nBread" });
    await until(async () => (await inPage("p0", "w.value")) === "Milk\nBread");
    await r.drive("p0");
    const v = await r.look("p0");
    assert.equal(v.controls.find((c) => c.label === "What to do")!.choices!.length, 5);
    for (const [text, i] of [["Show it", 2], ["Delete it", 3], ["Send it", 4]] as const) {
      await r.type("p0", /What to do/, text);
      assert.equal(await inPage("p0", "o.selectedIndex"), i, text);
    }
  });
  test("lists: a choice longer than what is kept of it is not picked; one that just fits is", async () => {
    await r.open("p0", `${at}/order`);
    await r.drive("p0");
    const c = (await r.look("p0")).controls.find((x) => x.label === "Terms")!;
    await assert.rejects(r.type("p0", /Terms/, c.choices![1]), /longer than what is kept of it.*They can pick it themselves/);
    assert.equal(await inPage("p0", "l.selectedIndex"), 0);
    await r.type("p0", /Terms/, "x".repeat(200));
    assert.equal(await inPage("p0", "l.selectedIndex"), 2);
  });
  test("lists: on a build's preview the same: only what it shows, and nothing where two read the same", async () => {
    await r.open("p0", `${at}/preview`);
    const pick = async (list: string, text: string) => { await inPage("p0", `window.done = null; pick(${JSON.stringify(list)}, ${JSON.stringify(text)}).then((x) => (window.done = x))`); return JSON.parse(String(await until(() => inPage("p0", "done")))); };
    assert.deepEqual(await pick("What to do", "Show"), ["", "1,0,0"]);
    assert.deepEqual(await pick("What to do", " delete  EVERYTHING "), ["", "0,0,0"]);
    assert.deepEqual(await pick("Which", "Uno"), ["", "0,1,0"], "of two with the same behind them");
    assert.deepEqual(await pick("Which", "Delete all"), ["", "0,2,0"], "as it is shown");
    assert.deepEqual(await pick("Which", "Grouped"), ["", "0,5,0"], "in a group he sees");
    for (const no of ["Blue", "z", "1", "Gone", "Behind", "Under"]) assert.deepEqual(await pick("Which", no), ["That is not one of its choices", "0,0,0"], no);
    for (const two of ["Same", "One"]) assert.deepEqual(await pick("Twice", two), ["Two of its choices read the same, so nothing was picked", "0,0,0"], two);
    assert.deepEqual(await pick("Twice", "ONE"), ["", "0,0,4"], "letter for letter it is one of them");
  });
  test("type: every letter lands in the field it was meant for or nowhere, wherever the page moves the cursor", async () => {
    await r.open("p0", `${at}/drift`);
    await r.drive("p0");
    const write = async (how: string, text: string, enter = false, field = /City/) => { await inPage("p0", `begin(${JSON.stringify(how)})`); const why = await r.type("p0", field, text, enter).then(() => "", (e: Error) => e.message); return { why, ...JSON.parse(String(await inPage("p0", "state()"))) }; };
    assert.deepEqual(await write("", "Miami, 33"), { why: "", city: "Miami, 33", note: "Note", rest: "" });
    assert.deepEqual(await write("", "Hello there", false, /Note/), { why: "", city: "", note: "Hello there", rest: "" });
    assert.deepEqual(await write("other", "abc"), { why: "", city: "abc", note: "Note", rest: "" }, "one that goes on by itself after the last letter is fine");
    // After a letter, inside one, into a frame, into one made that moment, and a field that is taken away.
    for (const [how, city] of [["other", "abc"], ["key", "ab"], ["frame", "abc"], ["new", "abc"], ["gone", "abc"]] as const) {
      const s = await write(how, "abcdefgh");
      assert.match(s.why, /writing stopped/, how);
      assert.deepEqual([s.city, s.rest], [city, ""], how);
    }
    const long = "abcdefghij".repeat(20), s = await write("late", long);
    assert.match(s.why, /writing stopped/);
    assert.equal(s.rest, "");
    assert.ok(s.city.length >= 150 && s.city.length < 200, String(s.city.length));
    assert.deepEqual((await write("enter", "x", true)).rest, "", "Enter does not press what the page puts under it");
    assert.match((await write("enter", "x", true)).why, /writing stopped/);
    // One that becomes a secret field on the way stays one.
    const secret = await write("secret", "abcdefgh");
    assert.match(secret.why, /writing stopped/);
    assert.deepEqual([secret.city, secret.rest], ["abc", ""]);
    // The next thing he does there himself works as ever.
    await inPage("p0", "begin('')");
    await r.drive("p0", false);
    await r.click("p0", 60, 60);
    await r.keys("p0", "me");
    assert.equal(JSON.parse(String(await inPage("p0", "state()"))).city, "me");
  });
  test("only look: a plain link is gone to at the address that was looked at; the page hears no press, and one that changed since is not followed", async () => {
    await r.open("p0", `${at}/ears`);
    await r.drive("p0");
    const v = await r.look("p0"), c = v.controls.find((x) => /The story/.test(x.label))!, b = v.controls.find((x) => /Not a link/.test(x.label))!, follow = (n: number, to: string) => r.host.order({ do: "follow", tab: "p0", n, look: v.look, to, say: "" });
    web.hits.length = 0;
    await assert.rejects(follow(c.n, `${at}/slow`), /not the same as when it was looked at/);
    await assert.rejects(follow(b.n, `${at}/`), /not the same|no plain link/);
    await follow(c.n, c.to!);
    assert.equal((await r.look("p0")).title, "home");
    await wait(300);
    assert.deepEqual(web.hits.map((h) => h.url), ["/"], "the page heard nothing of it");
    await r.open("p0", `${at}/ears`);
    await r.drive("p0");
    await r.press("p0", /The story/);
    await until(() => web.hits.some((h) => h.url.startsWith("/heard")));
  });
  test("press: a control under a bar that stays at the top is brought out from under it", async () => {
    await r.open("p0", `${at}/bar`);
    await r.drive("p0");
    await inPage("p0", "scrollTo(0, 400)");
    await r.press("p0", /The story/);
    assert.equal((await r.look("p0")).title, "home");
  });
  test("a yes ends with its step, also one that did not get to press", async () => {
    await r.open("p0", `${at}/yes`);
    await r.drive("p0");
    await inPage("p0", "const d=document.createElement('div');d.style='position:fixed;inset:0';document.body.append(d)");
    web.hits.length = 0;
    await assert.rejects(r.press("p0", /Send it/, { kind: "message", at: ["shop.localhost"] }), /lies over it/);
    await inPage("p0", "post('/api/send')");
    await until(() => evs(r.said, "leaving").length === 1);
    assert.deepEqual(web.hits.filter((h) => h.method === "POST"), []);
    await wait(4200);
    await inPage("p0", "post('/api/send')");
    await wait(500);
    assert.equal(evs(r.said, "leaving").length, 1, "and later it is not even asked about");
    assert.deepEqual(web.hits.filter((h) => h.method === "POST"), []);
  });
  test("a number: it means what it meant in the look it was judged on; after another look nothing is done with it, whatever stands there now", async () => {
    await r.open("p0", `${at}/swap`);
    await r.drive("p0");
    const orders = { press: { do: "press" }, type: { do: "type", text: "x", enter: false }, pick: { do: "type", text: "All", enter: false }, follow: { do: "follow", to: `${at}/says?Everything` } };
    for (const [k, o] of Object.entries(orders)) {
      await inPage("p0", `begin("${k}")`);
      const old = await r.look("p0"), step = (v: typeof old) => r.host.order({ tab: "p0", n: 1, look: v.look, say: "", yes: null, ...o } as never).then(() => "done", (e: Error) => e.message);
      assert.equal(old.controls[0].label, "Harmless", k);
      await inPage("p0", `swap("${k}")`);
      const now = await r.look("p0");
      assert.equal(now.controls[0].label, "Everything", k);
      assert.match(await step(old), /page was looked at again/, k);
      assert.deepEqual([await inPage("p0", "did.join()"), r.last("p0")!.s.title], ["", "swap"], k);
      assert.equal(await step(now), "done", `${k}, by the look of now`);
      if (k === "follow") assert.equal((await r.look("p0")).title, "says");
      else assert.equal(await inPage("p0", "did.join()"), `${k} Everything`);
    }
  });
  test("a number: a look waits for the step before it, so a step ends on what it began with, and one that waits behind the look does not begin", async () => {
    await r.open("p0", `${at}/swap`);
    await r.drive("p0");
    await inPage("p0", `begin("press")`);
    const v = await r.look("p0"), press = () => r.host.order({ do: "press", tab: "p0", n: 1, look: v.look, say: "", yes: null }).then(() => "done", (e: Error) => e.message), order: string[] = [];
    const first = press().then((x) => (order.push("step"), x));
    await until(() => evs(r.said, "ptr").length > 0); // it shows him where it goes now, for 750 ms
    await inPage("p0", `swap("press")`);
    const look = r.look("p0").then((x) => (order.push("look"), x)), second = press();
    assert.equal(await first, "done");
    assert.equal((await look).controls[0].label, "Everything");
    assert.match(await second, /page was looked at again/);
    assert.deepEqual([order, await inPage("p0", "did.join()")], [["step", "look"], "press Harmless"]);
  });
  test("two steps at once: the second waits for the first", async () => {
    await r.open("p0", `${at}/drift`);
    await r.drive("p0");
    await inPage("p0", "begin('')");
    const v = await r.look("p0"), n = (l: RegExp) => v.controls.find((c) => l.test(c.label))!.n, type = (l: RegExp, text: string) => r.host.order({ do: "type", tab: "p0", n: n(l), look: v.look, text, enter: false, say: "", yes: null });
    await Promise.all([type(/City/, "a".repeat(60)), type(/Other/, "b".repeat(60))]);
    assert.deepEqual(JSON.parse(String(await inPage("p0", "state()"))), { city: "a".repeat(60), note: "Note", rest: "b".repeat(60) });
  });
  test("two steps at once: one that waited its turn is over when he takes the page back, also when he hands it over again; so is a look", async () => {
    await r.open("p0", `${at}/drift`);
    await r.drive("p0");
    await inPage("p0", "begin('')");
    const v = await r.look("p0"), type = (l: RegExp, text: string) => r.host.order({ do: "type", tab: "p0", n: v.controls.find((c) => l.test(c.label))!.n, look: v.look, text, enter: false, say: "", yes: null }).then(() => "done", (e: Error) => e.message), first = type(/City/, "a".repeat(60)), second = type(/Other/, "bbb");
    await wait(1300);
    await r.drive("p0", false);
    await r.drive("p0");
    assert.match(await first, /took the page back/);
    assert.match(await second, /took the page back/);
    await wait(300);
    assert.equal(JSON.parse(String(await inPage("p0", "state()"))).rest, "", "nothing of the second was written");
    // A look that waits for a slow page belongs to the hand-over it was asked in too.
    void r.host.order({ do: "go", tab: "p0", url: `${at}/slow` });
    await until(() => tabOf("p0").sheets[0].loading);
    const look = r.look("p0").then(() => "seen", (e: Error) => e.message);
    await wait(200);
    await r.drive("p0", false);
    await r.drive("p0");
    assert.match(await look, /took the page back/);
  });
  test("takeover: what was asked of the page before a letter, before Enter or before going back does not outlast it", async () => {
    // He takes it back in the moment the page answers.
    const line = (r.host as unknown as { line: { send(m: string, p?: Record<string, unknown>, s?: string, ms?: number): Promise<unknown> } }).line, was = line.send;
    const during = (what: RegExp, nth: number) => { let n = 0; line.send = async (m, p, s, ms) => { const v = await was.call(line, m, p, s, ms); if (what.test(`${m} ${p?.functionDeclaration ?? ""}`) && ++n === nth) void r.drive("p0", false); return v; }; };
    const typed = async (text: string, enter: boolean, nth: number) => {
      await r.open("p0", `${at}/drift`);
      await r.drive("p0");
      await inPage("p0", "begin(''); C.addEventListener('keydown', (e) => e.key === 'Enter' && (paid = 'ENTER'))");
      during(/sight\.on\(\)/, nth);
      try { assert.match(await r.type("p0", /City/, text, enter).then(() => "done", (e: Error) => e.message), /took the page back/); } finally { line.send = was; }
      await wait(150);
      return JSON.parse(String(await inPage("p0", "state()")));
    };
    assert.equal((await typed("abcdef", false, 4)).city, "abc", "a letter");
    assert.deepEqual(await typed("abc", true, 4), { city: "abc", note: "Note", rest: "" }, "Enter");
    assert.equal((await typed("x".repeat(140), false, 121)).city.length, 120, "a piece of a long text");
    await r.open("p0", `${at}/`);
    await r.host.order({ do: "go", tab: "p0", url: `${at}/form` });
    await until(() => r.last("p0")?.s.title === "form" && !r.last("p0")!.s.loading);
    await r.drive("p0");
    during(/^Page\.getNavigationHistory/, 1);
    try { assert.match(await r.host.order({ do: "back", tab: "p0" }).then(() => "done", (e: Error) => e.message), /took the page back/); } finally { line.send = was; }
    await wait(500);
    assert.equal(r.last("p0")!.s.title, "form");
    await r.host.order({ do: "nav", tab: "p0", by: -1 });
    await until(() => r.last("p0")?.s.title === "home"); // his own goes back as ever
  });
  test("takeover: letters stop in the middle, what was held is dropped, and nothing more is pressed", async () => {
    await r.open("p0", `${at}/deeds`);
    await r.drive("p0");
    const step = r.type("p0", /Notes/, "one two three four five six seven eight nine ten").then(() => "done", (e: Error) => e.message);
    await wait(1500);
    const t = Date.now();
    await r.drive("p0", false);
    assert.match(await step, /took the page back/);
    assert.ok(Date.now() - t < 200, `${Date.now() - t} ms`);
    await r.drive("p0");
    const v = await r.look("p0"), n = Number(/^(\d+)$/m.exec(v.text)?.[1]);
    assert.ok(n > 0 && n < 40, v.text);
    web.hits.length = 0;
    const held = r.press("p0", /Next page/).then(() => "done", (e: Error) => e.message), had = evs(r.said, "leaving").length;
    await until(() => evs(r.said, "leaving").length > had);
    await r.drive("p0", false);
    await held;
    await assert.rejects(r.host.order({ do: "press", tab: "p0", n: 1, look: v.look, say: "", yes: { kind: "money", at: ["shop.localhost"] } }), /took the page back/);
    await r.host.order({ do: "let", tab: "p0", ask: evs(r.said, "leaving").at(-1)!.ask, yes: true }); // a yes that comes late
    await wait(200);
    assert.deepEqual(web.hits.filter((h) => h.method === "POST"), []);
  });
  test("his hand does nothing to the page while Michael has it", async () => {
    await r.open("p0", `${at}/form`);
    await r.drive("p0");
    await r.click("p0", 60, 68);
    await r.keys("p0", "mine");
    assert.ok(!JSON.stringify(await r.look("p0")).includes("filled in by them"));
  });
  test("picture: it always comes, also when he comes back to a page that is on its way somewhere", async () => {
    const pics = (tab: string) => evs(r.said, "frame").filter((e) => e.tab === tab).length, none: string[] = [];
    await Promise.all(["w1", "w2", "w3", "w4"].map(async (tab, i) => {
      await r.host.order({ do: "show", tab, url: `${at}/`, size: DESK, seen: true });
      for (let n = 0; n < 5; n++) {
        await until(() => !r.last(tab)?.s.loading && pics(tab));
        await r.host.order({ do: "seen", tab, seen: false });
        await wait(250);
        const had = pics(tab);
        await Promise.all([r.host.order({ do: "go", tab, url: `${at}/form` }), wait((n + i) % 5).then(() => r.host.order({ do: "show", tab, url: `${at}/form`, size: DESK, seen: true }))]);
        await until(() => pics(tab) > had, 2500).catch(() => none.push(`${tab} round ${n}`));
      }
      await r.host.order({ do: "close", tab });
    }));
    assert.deepEqual(none, []);
  });
  test("picture: nothing white is shown while a slow site is still on its way", async () => {
    r.said.length = 0;
    void r.host.order({ do: "show", tab: "slow", url: `${at}/slow`, size: DESK, seen: true });
    await wait(700);
    assert.equal(evs(r.said, "frame").filter((e) => e.tab === "slow").length, 0);
    await until(() => evs(r.said, "frame").some((e) => e.tab === "slow"));
    assert.equal(r.last("slow")?.s.url, `${at}/slow`);
  });
  test("a phone gets the phone's page", async () => {
    await r.open("p1", `${at}/`, { ...DESK, w: 390, h: 760, scale: 2, touch: true });
    const f = await until(() => evs(r.said, "frame").findLast((e) => e.tab === "p1"));
    assert.equal(f.w, 390);
  });
});
