// Google's sign-in and Gmail, and WhatsApp's server, for the click tests: loopback only, made-up mail, nothing leaves.
// From test/helpers/stand-in-google.mjs, with sending, archiving, files and a sign-in Google ends.
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const PORT = Number(process.env.STANDIN_GOOGLE_PORT || 28895);
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const IDS = [
  { email: 'omer@harbor.example.com', name: 'Harbor' },
  { email: 'omer.personal@example.com', name: 'Omer (personal)' },
];
const codes = new Map(); // code → { email, challenge, redirect }
const bearers = new Map(); // access token → email
const refreshes = new Map(); // refresh token → email
const now = Date.now();
const H = 3600_000;
const mk = (id, from, name, subject, body, ago, labels, extra = {}) => ({ id, threadId: id, labelIds: labels, snippet: body.slice(0, 90), internalDate: String(now - ago), payload: { mimeType: 'multipart/mixed', headers: [{ name: 'From', value: `${name} <${from}>` }, { name: 'To', value: extra.to || 'omer@harbor.example.com' }, ...(extra.cc ? [{ name: 'Cc', value: extra.cc }] : []), { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@example.com>` }, { name: 'Date', value: new Date(now - ago).toUTCString() }], parts: [{ mimeType: 'text/plain', body: { data: b64url(body), size: body.length } }, ...[extra.file ?? []].flat().map((f, i) => ({ partId: String(i + 1), mimeType: 'application/pdf', filename: f, body: { attachmentId: `att${i + 1}`, size: 248_000 + i } }))] } });
const mailFor = () => ({
  'omer@harbor.example.com': [
    [mk('t0000001a', 'jonah@harbor.example.com', 'Jonah Ellis', 'November lease offers', 'Hi Omer,\n\nThe updated lease programs are ready. I’ve included the current GV80 and XC90 offers for your review.\n\nCould you confirm which offer you would like us to lead with? We can hold the allocation through Friday.\n\nJonah\nHarbor Motors', 2 * H, ['INBOX', 'UNREAD', 'STARRED', 'Label_1'], { file: 'November lease programs.pdf' })],
    [mk('t0000002b', 'zali@ahi.example.com', 'Zali', 'Client portal · ready for your review', 'The customer upload flow is ready. Phone layout, file validation and the dealer-assistance path have passed their checks.', 5 * H, ['INBOX', 'UNREAD'])],
    [mk('t0000003c', 'priya@example.com', 'Priya Raman', 'A quick question about pickup', 'Hi Omer, Thursday afternoon works for us. Is the 4 pm slot still open?', 7 * H, ['INBOX'])],
    [mk('t0000004d', 'omer@harbor.example.com', 'Omer', 'Re: SUV allocation', 'Thanks — please hold the white SUV until Friday.', 26 * H, ['SENT'], { to: 'jonah@harbor.example.com' })],
    [mk('t0000005e', 'promo@deals.example.com', 'Deals', 'You won a prize', 'Click here to claim.', 30 * H, ['SPAM'])],
  ],
  'omer.personal@example.com': [
    [mk('t0000006f', 'robin@example.com', 'Robin', 'Dinner on Sunday?', 'Hey Omer, would Sunday at 6 work for dinner?', 3 * H, ['INBOX', 'UNREAD', 'STARRED', 'CATEGORY_PERSONAL'])],
    [mk('t0000007g', 'orders@store.example.com', 'The Daily Store', 'Your order is on its way', 'Your order has shipped. Estimated arrival: Thursday.', 9 * H, ['INBOX'])],
  ],
});
// Each test gateway has a mailbox of its own, told apart by the port in its return address.
const boxes = new Map(), out = [], refused = new Set(), drafts = new Map(), breaks = new Map(), naming = new Map(), late = new Map();
const world = (port) => boxes.get(port) ?? (boxes.set(port, mailFor()), boxes.get(port));


function matches(msgs, q) {
  const named = /^rfc822msgid:(\S+)$/.exec(q);
  if (named) return msgs.some((m) => m.payload.headers.some((h) => h.name === 'Message-ID' && h.value === `<${named[1]}>`));
  const after = /\bafter:(\d+)/.exec(q);
  if (after) return msgs.some((m) => Number(m.internalDate) >= Number(after[1]) * 1000) && matches(msgs, q.replace(after[0], ''));
  q = q.replace(/(from|to|cc|bcc):"([^"]+)"/g, '$1:$2');
  const group = /\{([^}]+)\}/.exec(q);
  if (group) return group[1].trim().split(/\s+/).some((w) => matches(msgs, w)) && matches(msgs, q.replace(group[0], ''));
  q = q.replace(/(?:category|newer_than):\S+/g, '').replace(/from:\(([^)]*)\)/g, (_, w) => w.trim().split(/\s+/).map((x) => `from:${x}`).join(' '));
  const from = msgs.map((m) => m.payload.headers.find((h) => h.name === 'From').value).join(' ').toLowerCase(), to = msgs.map((m) => m.payload.headers.filter((h) => /^(To|Cc|Bcc)$/.test(h.name)).map((h) => h.value).join(' ')).join(' ').toLowerCase();
  const terms = q.match(/-?(?:in|is):\w+|"[^"]+"|\S+/g) || [];
  const labels = new Set(msgs.flatMap((m) => m.labelIds));
  const text = msgs.map((m) => `${m.payload.headers.map((h) => h.value).join(' ')} ${Buffer.from(m.payload.parts[0].body.data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()}`).join(' ').toLowerCase();
  const LBL = { inbox: 'INBOX', sent: 'SENT', draft: 'DRAFT', spam: 'SPAM', trash: 'TRASH', starred: 'STARRED', unread: 'UNREAD' };
  return terms.every((t) => {
    const neg = t.startsWith('-');
    const w = neg ? t.slice(1) : t;
    const m = /^(in|is):(\w+)$/.exec(w);
    const who = /^(from|to|cc|bcc):(.+)$/.exec(w);
    const hit = who ? (who[1] === 'from' ? from : to).includes(who[2].toLowerCase()) : m ? labels.has(LBL[m[2]] || m[2].toUpperCase()) : text.includes(w.replace(/"/g, '').toLowerCase());
    return neg ? !hit : hit;
  });
}
const send = (res, code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => r(s)); });

http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (u.pathname === '/o/oauth2/v2/auth') {
    const q = u.searchParams;
    const redirect = q.get('redirect_uri'), state = q.get('state'), challenge = q.get('code_challenge');
    if (!redirect || !state || q.get('code_challenge_method') !== 'S256' || !challenge) return send(res, 400, 'bad request', 'text/plain');
    const pick = q.get('pick');
    if (pick !== null) {
      const id = IDS[Number(pick)];
      if (!id) return send(res, 400, 'no such account', 'text/plain');
      const code = b64url(randomBytes(16));
      codes.set(code, { email: id.email, challenge, redirect, port: new URL(redirect).port, scope: q.get('less') === null ? q.get('scope') : q.get('scope').replace(/\S*gmail\.modify/, '').trim() });
      res.writeHead(302, { Location: `${redirect}?code=${code}&state=${encodeURIComponent(state)}` });
      return res.end();
    }
    if (q.get('deny') !== null) { res.writeHead(302, { Location: `${redirect}?error=access_denied&state=${encodeURIComponent(state)}` }); return res.end(); }
    const link = (extra) => `?${new URLSearchParams([...q.entries()].filter(([k]) => k !== 'pick' && k !== 'deny' && k !== 'less')).toString()}&${extra}`;
    return send(res, 200, `<!doctype html><meta name=viewport content="width=device-width"><title>Sign in – Google Accounts (stand-in)</title><body style="font-family:system-ui;max-width:420px;margin:60px auto;color:#202124"><p style="color:#5f6368;font-size:12px">GOOGLE SIGN-IN · PREVIEW STAND-IN · SAMPLE ACCOUNTS</p><h1 style="font-weight:400">Choose an account</h1><p>to continue to <b>AHI</b> — read your mail and save drafts.</p>${[...IDS.keys()].map((i) => `<a data-less="${i}" href="${link(`pick=${i}&less=1`)}">without changing (${IDS[i].email})</a><br>`).join('')}${IDS.map((a, i) => `<p><a data-pick="${i}" href="${link(`pick=${i}`)}" style="display:block;padding:12px;border:1px solid #dadce0;border-radius:8px;color:#202124;text-decoration:none"><b>${a.name}</b><br><small>${a.email}</small></a></p>`).join('')}<p><a data-deny href="${link('deny=1')}">Cancel</a></p></body>`, 'text/html; charset=utf-8');
  }
  if (u.pathname === '/token' && req.method === 'POST') {
    const f = new URLSearchParams(await readBody(req));
    if (!f.get('client_id') || !f.get('client_secret')) return send(res, 401, { error: 'invalid_client' });
    let email, port, scope;
    if (f.get('grant_type') === 'authorization_code') {
      const c = codes.get(f.get('code')); codes.delete(f.get('code'));
      if (!c || c.redirect !== f.get('redirect_uri')) return send(res, 400, { error: 'invalid_grant' });
      if (b64url(createHash('sha256').update(f.get('code_verifier') || '').digest()) !== c.challenge) return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE' });
      ({ email, port, scope } = c);
    } else if (f.get('grant_type') === 'refresh_token') {
      ({ email, port } = refreshes.get(f.get('refresh_token')) ?? {});
      if (!email || refused.has(`${port} ${email}`)) return send(res, 400, { error: 'invalid_grant' });
    } else return send(res, 400, { error: 'unsupported_grant_type' });
    const access = b64url(randomBytes(18));
    bearers.set(access, { email, port });
    const reply = { access_token: access, expires_in: 3599, token_type: 'Bearer', ...(scope ? { scope } : {}) };
    if (f.get('grant_type') === 'authorization_code') { const r = b64url(randomBytes(18)); refreshes.set(r, { email, port }); refused.delete(`${port} ${email}`); reply.refresh_token = r; }
    return send(res, 200, reply);
  }
  // WhatsApp's own server, for what the desk sends: written down, delivered nowhere.
  if (u.pathname.startsWith('/graph/')) { out.push({ to: 'whatsapp', body: JSON.parse((await readBody(req)) || '{}') }); return send(res, 200, { messages: [{ id: `wamid.${out.length}` }] }); }
  if (u.pathname === '/test/reset') { const q = u.searchParams.get('port'); boxes.delete(q); naming.delete(q); late.delete(q); for (let i = out.length; i--;) if (out[i].port === q) out.splice(i, 1); return send(res, 200, {}); }
  // The next send stops halfway: `before` it goes, or `after` it went and before anybody is told.
  if (u.pathname === '/test/break') { breaks.set(u.searchParams.get('port'), u.searchParams.get('when')); return send(res, 200, {}); }
  // What Google does with a letter's own name: `google` gives it another and keeps ours beside it, `lost` keeps nothing. And a letter that went is not to be seen in Sent until `show`.
  if (u.pathname === '/test/names') { naming.set(u.searchParams.get('port'), u.searchParams.get('how')); return send(res, 200, {}); }
  if (u.pathname === '/test/hide') { late.set(u.searchParams.get('port'), []); return send(res, 200, {}); }
  if (u.pathname === '/test/show') { for (const go of late.get(u.searchParams.get('port')) ?? []) go(); late.delete(u.searchParams.get('port')); return send(res, 200, {}); }
  // He opens the draft in Gmail and changes it, or throws it away.
  if (u.pathname === '/test/draft') { const b = JSON.parse(await readBody(req)); for (const [k, d] of drafts) if (k.startsWith(`${b.port} `)) { const x = out.find((y) => y.draft === k.split(' ')[1]); if (b.drop) { drafts.delete(k); out.splice(out.indexOf(x), 1); } else { d.raw = Buffer.from(Buffer.from(d.raw, 'base64url').toString().replace(/^To: .*$/m, `To: ${b.to}`)).toString('base64url'); x.mail = Buffer.from(d.raw, 'base64url').toString(); } } return send(res, 200, {}); }
  // A letter that arrives, in a conversation he already has or in a new one.
  if (u.pathname === '/test/mail') { const b = JSON.parse(await readBody(req)), box = world(b.port)[b.email], x = mk(b.id, b.from, b.name ?? b.from, b.subject ?? '', b.body ?? '', b.ago ?? 0, b.labels ?? ['INBOX', 'UNREAD'], b), t = box.find((y) => y[0].threadId === b.thread); if (t) t.push({ ...x, threadId: b.thread }); else box.push([x]); return send(res, 200, {}); }
  if (u.pathname === '/test/out') return send(res, 200, out);
  if (u.pathname === '/test/revoke') { for (const [k, v] of bearers) if (v.port === u.searchParams.get('port') && v.email === u.searchParams.get('email')) bearers.delete(k); refused.add(`${u.searchParams.get('port')} ${u.searchParams.get('email')}`); return send(res, 200, {}); }
  const { email, port } = bearers.get((req.headers.authorization || '').replace(/^Bearer /, '')) ?? {};
  if (!email) return send(res, 401, { error: { code: 401 } });
  if (u.pathname === '/userinfo') return send(res, 200, { email, name: IDS.find((i) => i.email === email)?.name });
  const box = world(port)[email] || [];
  let m;
  if ((m = /^\/gmail\/v1\/users\/me\/labels\/(\w+)$/.exec(u.pathname))) {
    const ts = box.filter((t) => t.some((x) => x.labelIds.includes(m[1])));
    return send(res, 200, { id: m[1], threadsTotal: ts.length, threadsUnread: ts.filter((t) => t.some((x) => x.labelIds.includes('UNREAD'))).length });
  }
  if (u.pathname === '/gmail/v1/users/me/threads') {
    const q = u.searchParams.get('q') || '';
    const spamTrash = u.searchParams.get('includeSpamTrash') === 'true';
    const ts = box.filter((t) => (spamTrash || !t.some((x) => x.labelIds.includes('SPAM') || x.labelIds.includes('TRASH'))) && matches(t, q));
    return send(res, 200, { threads: ts.map((t) => ({ id: t[0].threadId })) });
  }
  if ((m = /^\/gmail\/v1\/users\/me\/threads\/(\w+)$/.exec(u.pathname))) {
    const t = box.find((x) => x[0].threadId === m[1]);
    return t ? send(res, 200, { id: m[1], messages: t }) : send(res, 404, { error: { code: 404 } });
  }
  if (u.pathname === '/gmail/v1/users/me/drafts' && req.method === 'POST') {
    const b = JSON.parse((await readBody(req)) || '{}');
    if (!b.message?.raw) return send(res, 400, { error: { code: 400 } });
    const id = `r${randomBytes(6).toString('hex')}`, threadId = b.message.threadId ?? `n${randomBytes(6).toString('hex')}`;
    drafts.set(`${port} ${id}`, { threadId, raw: b.message.raw });
    out.push({ port, email, draft: id, threadId: b.message.threadId ?? null, mail: Buffer.from(b.message.raw, 'base64url').toString() });
    return send(res, 200, { id, message: { id: `m${id}`, threadId } });
  }
  if (u.pathname === '/gmail/v1/users/me/drafts/send' && req.method === 'POST') {
    const { id: was, message: now } = JSON.parse(await readBody(req)), d = drafts.get(`${port} ${was}`), broken = breaks.get(port);
    breaks.delete(port);
    if (!d) return send(res, 404, { error: { code: 404 } });
    if (broken === 'before') return send(res, 503, { error: { code: 503 } });
    if (now?.raw) { d.raw = now.raw; out.find((x) => x.draft === was).mail = Buffer.from(now.raw, 'base64url').toString(); }
    drafts.delete(`${port} ${was}`);
    const i = out.findIndex((x) => x.draft === was), { draft: _d, ...sentOut } = out[i], mail = sentOut.mail, h = (k) => new RegExp(`^${k}: (.*)$`, 'm').exec(mail)?.[1] ?? '';
    out.splice(i, 1);
    out.push(sentOut);
    const id = `s${out.length}00000${port}`, sent = { ...mk(id, email, 'Me', h('Subject'), 'sent', 0, ['SENT'], { to: h('To'), cc: h('Cc') }), threadId: d.threadId }, t = box.find((x) => x[0].threadId === d.threadId);
    const hs = sent.payload.headers, own = h('Message-ID'), how = naming.get(port), put = () => (t ? t.push(sent) : box.push([sent]));
    if (how !== 'google' && how !== 'lost' && own) hs.find((x) => x.name === 'Message-ID').value = own;
    if (how === 'google') hs.push({ name: 'X-Google-Original-Message-ID', value: own });
    if (how !== 'lost' && how !== 'google' && h('X-AHI-Letter')) hs.push({ name: 'X-AHI-Letter', value: h('X-AHI-Letter') });
    if (late.has(port)) late.get(port).push(put); else put();
    if (broken === 'after') return void req.socket.destroy();
    return send(res, 200, { id, threadId: d.threadId });
  }
  if ((m = /^\/gmail\/v1\/users\/me\/drafts\/(\w+)$/.exec(u.pathname))) {
    const k = `${port} ${m[1]}`, had = drafts.has(k);
    if (had && req.method === 'DELETE') { drafts.delete(k); out.splice(out.findIndex((x) => x.draft === m[1]), 1); res.writeHead(204); return void res.end(); }
    return had ? send(res, 200, { id: m[1] }) : send(res, 404, { error: { code: 404 } });
  }
  if (u.pathname === '/gmail/v1/users/me/messages' && req.method === 'GET') return send(res, 200, { messages: box.flat().filter((x) => matches([x], u.searchParams.get('q') || '')).map((x) => ({ id: x.id })) });
  if ((m = /^\/gmail\/v1\/users\/me\/messages\/(\w+)$/.exec(u.pathname))) { const x = box.flat().find((y) => y.id === m[1]); return x ? send(res, 200, x) : send(res, 404, { error: { code: 404 } }); }
  if ((m = /^\/gmail\/v1\/users\/me\/threads\/(\w+)\/modify$/.exec(u.pathname)) && req.method === 'POST') {
    const b = JSON.parse(await readBody(req)), t = box.find((x) => x[0].threadId === m[1]);
    if (!t) return send(res, 404, { error: { code: 404 } });
    for (const x of t) x.labelIds = [...new Set([...x.labelIds.filter((l) => !b.removeLabelIds.includes(l)), ...b.addLabelIds])];
    return send(res, 200, { id: m[1] });
  }
  if ((m = /^\/gmail\/v1\/users\/me\/messages\/(\w+)\/attachments\/(\w+)$/.exec(u.pathname))) return send(res, 200, { data: b64url('%PDF-1.4 made up for the tests') });
  return send(res, 404, { error: { code: 404 } });
}).listen(PORT, '127.0.0.1', () => console.log(`google stand-in on 127.0.0.1:${PORT}`));
