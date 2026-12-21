// Full-page screenshot through Chrome's DevTools protocol (node --experimental-websocket fullshot.mjs <url> <out.png> [width]).
import { spawn } from 'node:child_process';
import { writeFileSync, readdirSync } from 'node:fs';
const [url, out, width = '1280'] = process.argv.slice(2);
const dir = `${process.env.HOME}/.cache/ms-playwright/` + readdirSync(`${process.env.HOME}/.cache/ms-playwright`).find((d) => d.startsWith('chromium_headless_shell'));
const bin = `${dir}/${readdirSync(dir).find((d) => d.startsWith('chrome-'))}/chrome-headless-shell`;
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(bin, ['--no-sandbox', '--hide-scrollbars', '--force-prefers-reduced-motion', `--remote-debugging-port=${port}`, `--window-size=${width},900`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const wait = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); wait.get(m.id)?.(m.result); });
  const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  await send('Page.enable');
  await send('Page.navigate', { url });
  await sleep(3500);
  const { cssContentSize: s } = await send('Page.getLayoutMetrics');
  const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: s.width, height: s.height, scale: 1 } });
  writeFileSync(out, Buffer.from(data, 'base64'));
  console.log(out, Math.round(s.width), 'x', Math.round(s.height));
  ws.close();
} finally { chrome.kill(); }
