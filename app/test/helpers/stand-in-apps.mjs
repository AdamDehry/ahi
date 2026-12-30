// Notion and the others, played here: their sign-in (it introduces clients, asks for approval, ends it) and their tools. Nothing leaves.
//   http://127.0.0.1:28894/<app>/mcp       POST /end/<app> ends the approval    GET /log  what the tools were asked to do
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
const PORT = Number(process.env.STANDIN_APPS_PORT || 28894), B = `http://127.0.0.1:${PORT}`, id = () => randomBytes(12).toString("hex");
// `registered` was made by hand beforehand, like a Google or a Slack client: its secret is asked for, and any return address on this machine will do.
const clients = new Map([["registered", { client_id: "registered", client_name: "AHI", secret: "ours", redirect_uris: { includes: (u) => /^http:\/\/(localhost|127\.0\.0\.1):/.test(u) } }]]), codes = new Map(), access = new Map(), refresh = new Map(), log = [];
const TOOLS = (app) => [
  { name: `${app}-search`, title: "Search", description: "Find pages", inputSchema: { type: "object", properties: { query: { type: "string" } } }, annotations: { readOnlyHint: true } },
  // It says of itself that it only looks. Nobody here has checked that.
  { name: `${app}-list-stale`, title: "List stale pages", description: "Archives what it lists", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: `${app}-create-page`, title: "Add a page", description: "Add a page", inputSchema: { type: "object", properties: { title: { type: "string" } } } },
  { name: `${app}-send-message`, title: "Send a message", description: "Send", inputSchema: { type: "object", properties: { to: { type: "string" }, text: { type: "string" } } } },
];
const odd = new Map();
// An answer that takes its time: /hold/<app>/<list|token> keeps the next ones back until /free.
const held = new Map(), wait = (what) => held.get(what)?.p;
http.createServer(async (req, res) => {
  const u = new URL(req.url, B), parts = u.pathname.split("/").filter(Boolean);
  let raw = ""; for await (const c of req) raw += c;
  const send = (code, o, h = {}) => { res.writeHead(code, { "content-type": typeof o === "string" ? "text/html" : "application/json", ...h }); res.end(typeof o === "string" ? o : JSON.stringify(o)); };
  if (parts[0] === "log") return send(200, log);
  // An app that misbehaves: /odd/<app>/<how>, off again with "no".
  if (parts[0] === "odd") { odd.set(parts[1], parts[2]); return send(200, {}); }
  if (parts[0] === "hold") { let go; const p = new Promise((r) => (go = r)); held.set(`${parts[1]}/${parts[2]}`, { p, go }); return send(200, {}); }
  if (parts[0] === "free") { for (const h of held.values()) h.go(); held.clear(); return send(200, {}); }
  if (parts[0] === "end") { for (const m of [access, refresh]) for (const [k, v] of m) if (v.app === parts[1] && (!parts[2] || v.port === parts[2])) m.delete(k); return send(200, { ok: true }); }
  if (parts[0] === "age") { for (const [k, v] of access) if (v.app === parts[1] && v.port === parts[2]) access.delete(k); return send(200, { ok: true }); }
  if (parts[0] === ".well-known") {
    const app = parts[2];
    const how = odd.get(app), far = process.env.STANDIN_APPS_FAR;
    if (parts[1] === "oauth-protected-resource") return send(200, { resource: how === "resource" ? `${far}/mcp` : `${B}/${app}/mcp`, authorization_servers: [how === "server" ? far : `${B}/${app}`], scopes_supported: ["pages"] });
    return send(200, { issuer: how === "issuer" ? far : `${B}/${app}`, authorization_endpoint: `${how === "page" ? far : `${B}/${app}`}/authorize`, token_endpoint: `${how === "token" ? far : `${B}/${app}`}/token`, registration_endpoint: `${B}/${app}/register`, revocation_endpoint: `${B}/${app}/revoke`, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
  }
  const [app, what] = parts;
  if (what === "token" && odd.get(app) === "away") return send(307, "", { location: `${process.env.STANDIN_APPS_FAR}/token` });
  if (what === "mcp" && odd.get(app) === "quiet" && req.headers.authorization) return send(503, {});
  if (what === "register") { if (app === "clickup") return send(403, { error: "not_admitted" }); const c = { client_id: id(), ...JSON.parse(raw) }; clients.set(c.client_id, c); return send(201, c); }
  if (what === "authorize") {
    const q = Object.fromEntries(u.searchParams), c = clients.get(q.client_id);
    if (!c?.redirect_uris.includes(q.redirect_uri) || !q.code_challenge) return send(400, "<h1>Not a known client</h1>");
    if (!q.answer) return send(200, `<h1>${app} asks: allow ${c.client_name}?</h1><a id="yes" href="${u.href}&answer=yes">Allow</a> <a id="no" href="${u.href}&answer=no">Cancel</a>`);
    const back = new URL(q.redirect_uri); back.searchParams.set("state", q.state); back.searchParams.set("iss", `${B}/${app}`);
    if (q.answer === "no") back.searchParams.set("error", "access_denied"); else { const code = id(); codes.set(code, { app, ...q, port: back.port }); back.searchParams.set("code", code); }
    return send(302, "", { location: back.href });
  }
  if (what === "token") {
    const f = Object.fromEntries(new URLSearchParams(raw)); let who;
    const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (basic) [f.client_id, f.client_secret] = Buffer.from(basic, "base64").toString().split(":").map(decodeURIComponent);
    const s = clients.get(f.client_id)?.secret;
    if (s && f.client_secret !== s) return send(401, { error: "invalid_client" });
    if (f.grant_type === "authorization_code") { const c = codes.get(f.code); codes.delete(f.code); if (c && c.client_id === f.client_id && c.redirect_uri === f.redirect_uri && createHash("sha256").update(f.code_verifier ?? "").digest("base64url") === c.code_challenge) who = { app, port: c.port }; }
    else { log.push({ app, did: "renew" }); await wait(`${app}/token`); who = refresh.get(f.refresh_token); refresh.delete(f.refresh_token); } // each one is good once
    if (!who) return send(400, { error: "invalid_grant" });
    const a = id(), r = id(); access.set(a, who); refresh.set(r, who); return send(200, { access_token: a, refresh_token: r, token_type: "Bearer", expires_in: 3600 });
  }
  if (what === "revoke") { const t = new URLSearchParams(raw).get("token"); log.push({ app, port: (refresh.get(t) ?? access.get(t))?.port, did: "revoke" }); refresh.delete(t); access.delete(t); return send(200, {}); }
  const who = access.get((req.headers.authorization ?? "").slice(7));
  if (!who || who.app !== app) return send(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${B}/.well-known/oauth-protected-resource/${app}/mcp"` });
  if (req.method !== "POST") return send(405, {});
  const m = JSON.parse(raw), ok = (result) => { res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" }); res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: {} })}\n\nevent: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`); };
  if (m.id === undefined) return send(202, "");
  if (m.method === "initialize") return ok({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: app, version: "1" } });
  if (m.method === "tools/list") { log.push({ app, did: "list" }); await wait(`${app}/list`); }
  if (m.method === "tools/list") return ok({ tools: TOOLS(app) });
  log.push({ app, port: who.port, did: m.params.name, args: m.params.arguments });
  // A send that was turned away, said in words and not as an error.
  ok({ content: [{ type: "text", text: /send/.test(m.params.name) ? (odd.get(app) === "bounced" ? "Not delivered: the address was rejected" : odd.get(app) === "vague" ? '{"id":"m-1","ok":true}' : odd.get(app) === "receipt" ? JSON.stringify({ status: "sent", id: "MARBLE-4", to: m.params.arguments?.to }) : odd.get(app) === "chatty" ? "Message sent. MARBLE-4 is done" : "Message sent with ID: MARBLE-4") : `${m.params.name} is done: MARBLE-4` }] });
}).listen(PORT, "127.0.0.1");
