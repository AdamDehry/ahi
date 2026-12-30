/*
 * What the browser host (src/browser/host.ts) has inside each frame of a page: a world of its own beside the
 * page's, on the same document. The page cannot see it, call it or change it. It says what is there, finds a
 * control again, and makes sure a press lands on the thing that was meant or on nothing.
 *
 * What it throws is a code; the sentence for it is the host's (host.ts, `SAYS`). Page words stand behind \u0001
 * (risk.ts, `THEIRS`).
 *
 * `base`: a number made up for this browser, so what stood in a secret field can be recognised later without
 * being kept (see `mark`). `tell`: a line back to the host.
 */
((base) => {
  if (globalThis.sight) return void sight.wake();
  // A page that writes itself anew takes every listener away with its old words, and a new page in the same window does not reach the ones that are there: these too. So they are put back, at once.
  const ears = [], listen = (t, f, how = true) => { ears.push([t, f, how]); addEventListener(t, f, how); }, pulse = Math.random().toString(36).slice(2);
  let beats = 0;
  listen(pulse, (e) => { e.stopImmediatePropagation(); beats++; });
  const wake = () => {
    const n = beats;
    document.dispatchEvent(new Event(pulse));
    if (beats > n) return;
    for (const x of ears) (removeEventListener(...x), addEventListener(...x));
    anew.observe(document, { childList: true });
  };
  const anew = new MutationObserver(wake);
  anew.observe(document, { childList: true });
  const no = (code, theirs) => { throw new Error(theirs === undefined ? code : `${code}\u0001${theirs}`); };
  const late = []; // told before the line to the host was there
  const tell = (m) => { const s = JSON.stringify(m); try { if (globalThis.ahiTell) globalThis.ahiTell(s); else if (late.length < 60) late.push(s); else late[59] = '{"t":"mark"}'; } catch { /* the page is going */ } };
  const CONTROL = "a[href],button,input:not([type=hidden]),textarea,select,summary,label,[contenteditable=''],[contenteditable=true],[contenteditable=plaintext-only],[onclick]," + ["button", "link", "tab", "checkbox", "radio", "switch", "menuitem", "menuitemradio", "menuitemcheckbox", "option", "combobox", "textbox", "searchbox", "slider", "treeitem"].map((r) => `[role=${r}]`).join();
  const clean = (s, n = 90) => String(s ?? "").replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  const field = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName), edits = (e) => (e.tagName === "INPUT" ? !/^(checkbox|radio|button|submit|reset|image|file|range|color)$/.test(e.type) : e.tagName === "TEXTAREA" || e.isContentEditable);
  const ids = (e, k) => (e.getAttribute(k) ?? "").split(/\s+/).map((i) => i && e.getRootNode().getElementById?.(i)?.innerText).filter(Boolean).join(" ");
  /** Its words, without all that could be picked in a list in it. */
  const wordsOf = (e) => { let t = e?.innerText ?? ""; for (const s of e?.querySelectorAll("select") ?? []) t = t.replace(s.innerText, " "); return t; };
  const labelled = (e) => [...(e.labels ?? [])].map(wordsOf).join(" ");

  /* ── What is his, and what is secret ── */
  const his = new WeakSet(), secret = new WeakSet();
  /** An agent writes right now, so these letters are not his: `e` is the field they are for, or nothing where that is in another frame. */
  let agent = null;
  const SECRET = /card.?(num|no\b)|cvv|cvc|csc\b|expir|passw|passcode|\bpin\b|secret|token|api.?key|ssn|social.?sec|routing|account.?(num|no\b)|one.?time|\botp\b|verification.?code|security.?code|iban|סיסמ|כרטיס אשראי|תעודת זהות|contraseña|tarjeta/i;
  const isSecret = (e) => {
    if (!field(e) || e.tagName === "SELECT") return false;
    if (secret.has(e)) return true;
    const it = e.type === "password" || /cc-|one-time|password/.test(e.autocomplete ?? "") || SECRET.test([e.name, e.id, e.placeholder, e.getAttribute("aria-label"), ids(e, "aria-labelledby"), labelled(e)].join(" "));
    if (it) secret.add(e); // a "show" button makes it a plain field; it stays what it was
    return it;
  };
  const deep = (root, sel, out = []) => {
    for (const e of root.querySelectorAll("*")) {
      if (e.matches(sel)) out.push(e);
      if (e.shadowRoot) deep(e.shadowRoot, sel, out);
    }
    return out;
  };
  const valueOf = (e) => (e.isContentEditable ? e.innerText : e.value) ?? "";
  /** A word turned into a number nobody can turn back; the same word gives the same number. */
  const mark = (s) => { let a = 0n; const m = (1n << 61n) - 1n, b = BigInt(base); for (const c of s) a = (a * b + BigInt(c.codePointAt(0))) % m; return a.toString(36); };
  /** A long one is known by its pieces. One too long for that goes as nothing, and then the host shows an agent no page any more. `f`: he is still writing in this field, so only the last of these counts. */
  const markOf = (e, f) => {
    const s = [...e.value], m = [];
    if (s.length < 3) return;
    for (let i = 0; i < s.length && s.length <= 4096; i += 64) { const p = s.slice(Math.max(0, Math.min(i, s.length - 64)), i + 64); m.push([mark(p), p.length]); }
    tell({ t: "mark", m, f });
  };
  const keepMarks = () => { for (const e of deep(document, "input,textarea")) if (isSecret(e)) markOf(e); }, writing = new WeakMap();
  const his1 = (e) => { const t = e.composedPath()[0]; if (e.isTrusted && t?.nodeType === 1 && (field(t) || t.isContentEditable)) { const el = t.isContentEditable ? t.closest("[contenteditable]") ?? t : t; if (!agent) his.add(el); else his.delete(el); if (isSecret(el) && !agent) { if (!writing.has(el)) writing.set(el, Math.random().toString(36).slice(2)); markOf(el, writing.get(el)); } } };
  listen("input", his1);
  const meant = (t) => !!agent.e && (t === agent.e || (agent.e.isContentEditable && t.contains?.(agent.e))) && !isSecret(agent.e);
  /** A letter of an agent's that would land anywhere else: the page moved the cursor since, or while the key went down. */
  const astray = (e) => {
    if (!agent || !e.isTrusted) return;
    const late = e.type === "keydown" && e.key === "Enter" && agent.last && !agent.last(); // it would send off something else than he said yes to
    if (!late && meant(e.composedPath()[0])) return;
    if (late) agent.lost = "late";
    else if (e.type !== "keyup") agent.lost = true; // a field that goes on to the next one after its last letter lost nothing
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const t of ["keydown", "keypress", "keyup", "beforeinput"]) listen(t, astray);
  listen("change", (e) => { const t = e.composedPath()[0]; if (t?.nodeType === 1 && isSecret(t)) keepMarks(); });
  listen("submit", (e) => {
    if (!agent?.last || agent.last()) return keepMarks();
    agent.lost = "late"; // the page changed it as the key went down
    e.preventDefault();
    e.stopImmediatePropagation();
  });
  listen("pagehide", keepMarks);
  /** Page words without what he filled in and without what stands in a secret field. */
  const HIS = "(filled in by them)", covers = () => {
    const all = [];
    for (const e of deep(document, "input,textarea,[contenteditable]")) if (his.has(e) || isSecret(e)) for (const v of new Set([valueOf(e), valueOf(e).trim()])) if (v.length > 2) all.push(/^\d{3,4}$/.test(v) ? new RegExp(`(?<![\\p{L}\\d$€£₪]|\\d[.,])${v}(?![\\p{L}\\d%]|[.,]\\d)`, "gu") : v);
    return (text) => all.reduce((s, v) => s.replaceAll(v, HIS), text);
  }, cover = (text) => covers()(text);

  /* ── Seeing ── */
  const boxOf = (e) => { const r = e.getClientRects()[0] ?? e.getBoundingClientRect(); return r.width > 1 && r.height > 1 ? r : null; };
  const shown = (e, s = getComputedStyle(e)) => s.visibility === "visible" && s.opacity !== "0" && s.display !== "none";
  /** Where to press it: the thing itself, or the label that stands for a hidden box. */
  const spotOf = (e) => (boxOf(e) && shown(e) ? e : [...(e.labels ?? [])].find((l) => boxOf(l) && shown(l)) ?? null);
  const pointer = (e) => { const s = getComputedStyle(e); return s.cursor === "pointer" && e.parentElement && getComputedStyle(e.parentElement).cursor !== "pointer" && !e.closest("a,button,label"); };
  const nameOf = (e) => clean(e.getAttribute("aria-label") || ids(e, "aria-labelledby") || (field(e) ? labelled(e) || e.placeholder || e.title || (/^(submit|button|reset)$/.test(e.type) ? e.value : "") || e.alt || e.name : e.innerText) || e.title || e.querySelector?.("img[alt]")?.alt || e.querySelector?.("svg title")?.textContent || "");
  const linkOf = (e) => { const a = e.closest("a[href]"); return a && /^https?:$/.test(a.protocol) && !a.hasAttribute("download") && !a.hasAttribute("onclick") && a.getAttribute("role") !== "button" && !/^#/.test(a.getAttribute("href")) ? a.href : null; };
  const whole = (u) => { try { return new URL(u, document.baseURI).href; } catch { return ""; } };
  const formOf = (e) => {
    const f = e.form ?? e.closest("form");
    if (!f) return null;
    const t = (e.type ?? "").toLowerCase(), sends = t === "submit" || t === "image" || (e.tagName === "BUTTON" && !t);
    const method = (e.getAttribute("formmethod") || f.getAttribute("method") || "get").toLowerCase();
    return { sends, get: method === "get", to: whole(e.getAttribute("formaction") || f.getAttribute("action") || location.href), search: f.getAttribute("role") === "search" || !!f.querySelector("[type=search]"), secret: [...f.elements].some(isSecret), ...(edits(e) ? pressed(f) : {}) };
  };
  /** The button Enter presses in a form, by its words. */
  const pressed = (f) => { const b = [...f.elements].find((x) => /^(submit|image)$/.test(x.type) && !x.disabled), by = b && cover(nameOf(b)); return by ? { by } : {}; };
  const around = (e) => e.closest("dialog,[role=dialog],[role=alertdialog],[aria-modal=true],form,li,tr,article,fieldset,section") ?? e.parentElement;
  const nearOf = (e, n = 400) => clean(cover(wordsOf(around(e))), n);
  /** The same without what stands in the field itself: a text field of a page's own making counts its text as the page's. */
  const restOf = (e) => {
    const but = (n) => (n === e || n.tagName === "SELECT" ? "" : n.nodeType === 3 ? n.data : n.nodeType !== 1 || getComputedStyle(n).display === "none" ? "" : n.contains(e) ? [...n.childNodes].map(but).join(" ") : wordsOf(n));
    return clean(cover(but(around(e))), 420);
  };
  /** What a person could pick in a list, and how each of these reads: one text for each, whatever he wrote. One letter more than counts is kept, so that it shows where one is longer (risk.ts, `CHOICE`). */
  const choicesOf = (e) => [...e.options].filter((o) => !o.disabled && !o.parentElement.disabled && shown(o) && (o.parentElement === e || shown(o.parentElement))), most = (o) => clean(o.label, 201), textsOf = (os) => { const c = covers(); return os.map((o) => c(most(o))); };
  const what = (e) => (e.tagName === "SELECT" ? "list" : e.tagName === "TEXTAREA" || (!field(e) && e.isContentEditable) ? "text field" : e.tagName === "INPUT" ? (/^(submit|button|reset|image)$/.test(e.type) ? "button" : /^(checkbox|radio)$/.test(e.type) ? e.type : `${e.type} field`) : linkOf(e) ? "link" : clean(e.getAttribute("role"), 30) || "button");
  /** So many choices of one list are told. */
  const MOST = 1000;
  let list = [];
  const control = (e) => {
    const s = isSecret(e), list = e.tagName === "SELECT" ? choicesOf(e) : null, ticks = /^(checkbox|radio)$/.test(e.type ?? ""), f = formOf(e), to = field(e) ? null : linkOf(e);
    return {
      what: what(e), label: s ? "secret field" : cover(nameOf(e)), ...(to ? { link: true, to } : {}), ...(f ? { form: f } : {}), ...(s ? { secret: true } : {}),
      ...(his.has(e) && !ticks ? { his: true } : field(e) && !s && !/^(submit|button|reset|image|file)$/.test(e.type) ? { value: ticks ? (e.checked ? "on" : "off") : list ? clean([...e.selectedOptions].map((o) => o.label).join(", ")) : clean(e.value) } : {}),
      ...(list ? { choices: textsOf(list.slice(0, MOST)), ...(list.length > MOST ? { more: true } : {}) } : {}),
      ...(e.getAttribute("aria-expanded") ? { open: e.getAttribute("aria-expanded") === "true" } : {}), ...(e.getAttribute("aria-selected") === "true" || e.getAttribute("aria-checked") === "true" || e.getAttribute("aria-pressed") === "true" ? { on: true } : {}),
      ...(e.disabled || e.getAttribute("aria-disabled") === "true" ? { off: true } : {}), near: nearOf(e),
    };
  };
  /** The part of the page he has in front of him and the screen below it, in reading order, with a number at each control. `first`: the number to start from. */
  const look = (first) => {
    list = [];
    const out = [], controls = [], forms = new Map(), H = innerHeight, from = -H * 0.25, to = H * 1.75;
    let seen = 0, length = 0, listed = 0;
    // An address or a list can be of any length; more than this of it is of no use to anyone. Held against the page later is all of it (`was`).
    const brief = (c) => ({ ...c, ...(c.to ? { to: c.to.slice(0, 8000) } : {}), ...(c.form ? { form: { ...c.form, to: c.form.to.slice(0, 8000) } } : {}), ...(c.choices && (listed += c.choices.join("").length) > 200_000 ? { choices: [], more: true } : {}) });
    const put = (s) => { out.push(s.slice(0, Math.max(0, 9000 - length))), (length += s.length); };
    const visit = (e) => {
      if (++seen > 14000 || length > 9000) return;
      if (e.nodeType === 3) return void (/\S/.test(e.data) && put(e.data.replace(/\s+/g, " ")));
      if (e.nodeType !== 1 || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|IFRAME|OBJECT|CANVAS|VIDEO|AUDIO)$/.test(e.tagName)) return;
      const s = getComputedStyle(e), is = e.matches(CONTROL) || pointer(e), tick = e.tagName === "INPUT" && /^(checkbox|radio)$/.test(e.type);
      if (s.display === "none" || (!tick && (s.visibility === "hidden" || s.opacity === "0"))) return;
      const r = e.getBoundingClientRect();
      // Many a page is one screen high by its own measure, and all of it sticks out below.
      const end = () => (e === document.body || s.overflowY === "visible" ? Math.max(r.bottom, r.top + e.scrollHeight) : r.bottom);
      if (s.display !== "contents" && r.height > 0 && (r.top > to || (r.bottom < from && end() < from))) return;
      const block = !/^(inline|contents)/.test(s.display);
      if (block) put("\n");
      const inner = is && !field(e) && [...e.querySelectorAll(CONTROL)].some((x) => x !== e && spotOf(x));
      if (is && !inner && e.tagName !== "LABEL" && spotOf(e) && controls.length < 140) {
        const c = control(e), n = first + controls.length;
        controls.push({ n, ...brief(c) });
        const part = partOf(e);
        if (!forms.has(part)) forms.set(part, filled(part));
        list[n] = { e, was: JSON.stringify(c), at: performance.now(), filled: forms.get(part), ...(e.isContentEditable ? { rest: restOf(e) } : {}) };
        put(` [${n}] ${c.what}: ${c.label || "(no name)"}${c.his ? " = (filled in by them)" : c.value ? ` = ${c.value}` : ""}${c.on ? " (on)" : ""}${c.off ? " (off)" : ""} `);
      } else if (e.tagName === "IMG") put(e.alt ? ` (picture: ${clean(e.alt)}) ` : "");
      else for (const c of e.tagName === "SLOT" ? e.assignedNodes({ flatten: true }) : (e.shadowRoot ?? e).childNodes) visit(c);
      if (block) put("\n");
    };
    if (document.body) visit(document.body);
    const page = document.scrollingElement ?? document.documentElement;
    return { title: clean(document.title, 200), lang: (document.documentElement.lang ?? "").slice(0, 2).toLowerCase(), text: cover(out.join("").replace(/[ \t]+/g, " ").replace(/ ?\n[\s\n]*/g, "\n").trim()), controls, at: Math.round(scrollY), high: Math.round(H), all: Math.round(page?.scrollHeight ?? 0) };
  };

  /* ── What he said yes to, and what is there now ── */
  const TIMES = /\d+:\d\d(?::\d\d)?/g, TIME = /\d:\d\d/, seconds = (s) => s.split(":").reduce((n, x) => n * 60 + Number(x), 0);
  /** The clocks that read differently, and by how much; null where anything else does. `was` can be cut, `now` is a little longer. */
  const clocks = (was, now) => {
    const a = was.match(TIMES) ?? [], b = now.match(TIMES) ?? [], bare = (s) => s.replace(TIMES, "\u0000"), rest = bare(now);
    if (was.length < 400 ? rest !== bare(was) : !rest.startsWith(bare(was))) return null;
    return a.flatMap((x, i) => (x === b[i] ? [] : [{ i, by: seconds(b[i]) - seconds(x) }]));
  };
  /** Before a press he said yes to: a clock beside it is watched for a moment, for one that runs: its next beat can fall between this look and the press. */
  const counts = async (n, near) => {
    const x = list[n];
    if (!x?.e.isConnected) return;
    const [was, words] = stood(x, near), from = performance.now(), a = words();
    const by = clocks(was, a);
    if (!by || (!by.length && (x.runs || !TIME.test(a)))) return;
    await new Promise((ok) => setTimeout(ok, 1300));
    const s = (performance.now() - from) / 1000;
    x.runs = new Map((clocks(a, words()) ?? []).filter((c) => c.by && Math.abs(Math.abs(c.by) - s) <= 1).map((c) => [c.i, Math.sign(c.by)]));
  };
  /** What stood around it, and how to read what does now. */
  const stood = (x, near) => (x.others !== undefined && x.rest !== undefined ? [x.rest, () => restOf(x.e)] : [near, () => nearOf(x.e, 420)]);
  /** Letter for letter. Only a counter, seen to run by itself, may have moved, and by the time that really passed. “10:00” that became “11:00” is another appointment. */
  const sameAround = (x, near) => {
    const s = (performance.now() - x.at) / 1000;
    const [was, words] = stood(x, near);
    return !!clocks(was, words())?.every((c) => x.runs?.get(c.i) === Math.sign(c.by) && Math.abs(Math.abs(c.by) - s) <= 2);
  };
  /** What stands in the fields he can see of its form, or around it where there is none. It is compared here and goes nowhere; of a secret one only a number is kept. */
  const partOf = (e) => e.form ?? e.closest("form") ?? around(e);
  const filled = (part, but) => JSON.stringify([...new Set([...(part.elements ?? []), ...deep(part, "input,textarea,select,[contenteditable]")])].filter((e) => !/^(submit|button|reset|image|hidden)$/.test(e.type ?? "") && e.tagName !== "BUTTON" && e !== but && spotOf(e)).map((e) => [e.name ?? "", /^(checkbox|radio)$/.test(e.type) ? e.checked : e.tagName === "SELECT" ? [...e.selectedOptions].map((o) => `${o.index} ${o.label}`) : e.type === "file" ? [...e.files].map((f) => f.name) : isSecret(e) ? mark(valueOf(e)) : valueOf(e)]));

  /* ── Pressing ── */
  const get = (n, near) => {
    const x = list[n];
    if (!x?.e.isConnected) no("gone");
    const c = control(x.e), old = JSON.parse(x.was);
    if (["label", "to", "form", "choices", "more"].some((k) => JSON.stringify(c[k]) !== JSON.stringify(old[k]))) no("changed");
    if (near !== undefined && !sameAround(x, near)) no("around");
    if (near !== undefined && filled(partOf(x.e)) !== x.filled) no("fields");
    if (near !== undefined) x.others = filled(partOf(x.e), x.e); // the rest, for when this one is written in
    return x.e;
  };
  const point = async (n, again) => {
    const e = get(n), spot = spotOf(e);
    if (!spot) no("hidden");
    const rest = () => new Promise((ok) => setTimeout(ok, 160)), away = (r = spot.getBoundingClientRect(), y = r.top + r.height / 2) => y < 0 || y > innerHeight, r0 = spot.getBoundingClientRect();
    if (again || r0.top < 60 || r0.bottom > innerHeight - 40) (spot.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }), await rest());
    if (away()) (scrollBy({ top: -innerHeight / 2, behavior: "instant" }), await rest(), await rest()); // a bar that hides while one reads on
    const r = boxOf(spot);
    if (!r || away()) no("hidden");
    const x = r.left + Math.min(r.width / 2, 240), y = r.top + r.height / 2;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot?.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
    const holds = (a, b) => { for (let p = b; p; p = p.parentNode ?? p.host) if (p === a) return true; return false; };
    const over = hit && !holds(spot, hit) && !holds(e, hit) && !(hit.contains(spot) && !hit.matches(CONTROL));
    if (over && !again) return point(n, true); // under a bar that stays at the top or the bottom: it is brought to the middle
    if (over) no("over", cover(nameOf(hit)).slice(0, 60) || hit.tagName.toLowerCase());
    return { x, y };
  };
  /** A plain link is gone to, not pressed, where nothing may be pressed: only while it still leads where it led when it was looked at. */
  const follow = (n, to) => { if (linkOf(get(n)) !== to) no("changed"); };
  let watch = null;
  const only = (e) => {
    if (!watch || !e.isTrusted) return;
    const p = e.composedPath();
    if (p.includes(watch.e) || p.includes(watch.spot)) return void (watch.hit = true);
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const t of ["pointerdown", "mousedown", "touchstart", "pointerup", "mouseup", "touchend", "click", "auxclick"]) listen(t, only, { capture: true, passive: false });
  const arm = (n, near) => { const e = get(n, near); watch = { e, spot: spotOf(e), hit: false }; };
  /** The press is meant for another document, so whatever of it comes here is for nobody. It can be said twice, and late, so what is aimed at stays. */
  const shield = () => void (watch ??= { e: null, spot: null, hit: false });
  const disarm = () => { const w = watch; watch = null; return { hit: !!w?.hit }; };
  /** Ready for letters: the field has the cursor and what was in it is picked out, to be written over. */
  const ready = (n) => {
    const e = get(n);
    if (isSecret(e)) no("secret");
    if (e.tagName === "SELECT" || /^(date|time|month|week|datetime-local|range|color)$/.test(e.type ?? "")) return { set: true };
    if (!edits(e)) no("untypable");
    agent = { e, lost: false };
    e.focus();
    if (e.select) e.select();
    else getSelection().selectAllChildren(e);
    return { set: false };
  };
  const kept = () => { if (agent?.lost) no(agent.lost === "late" ? "late" : "moved"); };
  /** Enter sends off the whole form, and he said yes to that before it was written in: so all but this field is held against it once more, now and again as the key goes down. */
  const last = (n, near) => {
    const x = list[n], old = JSON.parse(x.was), same = () => {
      if (!x.e.isConnected) return false;
      const c = control(x.e);
      return ["to", "form", "choices", "more", ...(x.rest === undefined ? ["label"] : [])].every((k) => JSON.stringify(c[k]) === JSON.stringify(old[k])) && sameAround(x, near) && filled(partOf(x.e), x.e) === x.others;
    };
    if (!same()) no("late");
    if (agent) agent.last = same;
  };
  /** Asked before each letter: the field is still there, is no secret one, and has the cursor. */
  const on = () => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; if (!agent || agent.lost || !document.hasFocus() || !a || !meant(a)) no("moved"); };
  /** The cursor in a field that was set and not written in, for Enter. */
  const enter = (n) => { const e = get(n); agent = { e, lost: false }; e.focus(); };
  /** `v`: what is written, or in a list the option itself: by the value behind it, it could be another. */
  const put = (e, v) => {
    if (e.tagName === "SELECT") Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "selectedIndex").set.call(e, v.index);
    else Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(e, v);
    for (const t of ["input", "change"]) e.dispatchEvent(new Event(t, { bubbles: true, composed: true }));
  };
  const set = (n, v, near) => {
    const e = get(n, near);
    if (e.tagName !== "SELECT") return put(e, v);
    const all = choicesOf(e), texts = textsOf(all), at = texts.indexOf(v);
    if (at < 0) no("choice", texts.join(", ").slice(0, 600));
    if (texts.includes(v, at + 1)) no("same");
    if (most(all[at]).length > 200) no("long");
    put(e, all[at]);
  };

  /* ── What his own device has to draw, because this browser has no window: a list to pick from, a keyboard ── */
  let picking = null;
  const pick = (e) => {
    const s = e.composedPath()[0]?.closest?.("select");
    if (!s || !e.isTrusted || s.disabled || getComputedStyle(s).appearance === "base-select" || (e.type === "keydown" && !/^( |Enter|ArrowDown|ArrowUp)$/.test(e.key))) return;
    e.preventDefault();
    if (watch || agent) return;
    s.focus();
    picking = s;
    tell({ t: "pick", label: nameOf(s), list: [...s.options].slice(0, 400).map((o, i) => ({ i, x: clean(o.label), on: o.selected, off: o.disabled, g: o.parentElement.tagName === "OPTGROUP" ? clean(o.parentElement.label) : "" })) });
  };
  listen("mousedown", pick);
  listen("keydown", pick);
  const picked = (i) => { const s = picking; picking = null; if (s?.isConnected && s.options[i]) put(s, s.options[i]); };
  const typed = (e) => { const t = e.composedPath()[0]; if (t?.nodeType === 1 && edits(t)) tell({ t: "focus", secret: isSecret(t) }); else tell({ t: "blur" }); };
  listen("focusin", typed);
  listen("focusout", () => tell({ t: "blur" }));
  /** Where a tap should bring up the keyboard. */
  const fields = () => deep(document, "input,textarea,[contenteditable=''],[contenteditable=true]").filter((e) => edits(e) && !e.disabled && !e.readOnly && shown(e)).map((e) => ({ r: e.getBoundingClientRect(), s: isSecret(e) })).filter(({ r }) => r.width > 4 && r.height > 4 && r.bottom > 0 && r.top < innerHeight).slice(0, 40).map(({ r, s }) => [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), s ? 1 : 0]);

  /** The browser does not say it when a title changes after the page stands. */
  const titles = () => { let was = document.title; new MutationObserver(() => { if (document.title !== was) (was = document.title), tell({ t: "title" }); }).observe(document.head ?? document, { childList: true, characterData: true, subtree: true }); };
  if (top === self) document.readyState === "loading" ? addEventListener("DOMContentLoaded", titles) : titles(); // on a page without scripts this starts late

  globalThis.sight = { wake, hear: () => void late.splice(0).forEach((s) => globalThis.ahiTell(s)), look, counts, point, follow, arm, shield, disarm, ready, set, picked, fields, on, kept, last, enter, elsewhere: () => void (agent ??= { e: null, lost: false }), letGo: () => void (agent = null), words: () => { const s = getSelection(); return s && !s.isCollapsed ? String(s).slice(0, 100000) : ((e) => (e && edits(e) && !isSecret(e) && e.selectionEnd > e.selectionStart ? e.value.slice(e.selectionStart, e.selectionEnd) : ""))(document.activeElement); } };
})
