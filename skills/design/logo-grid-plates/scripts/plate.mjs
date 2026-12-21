// Put every SVG logo in a folder on one plate: cropped to its ink, centred, equal optical size, one maximum box.
//   SHELL_BIN=<chromium> PLAYWRIGHT=<a node_modules folder with playwright-core> node plate.mjs <in folder> <out folder>
// Only the viewBox and editor leftovers change: the drawing itself is never touched.
import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PLATE = [120, 72];   // every output has this shape (5:3), so one CSS box fits all
const MAX = [108, 60];     // no logo is drawn wider or taller than this on the plate
const AREA = 3500;         // width x height a logo aims for: what makes a round badge and a long wing look the same size

const [from, to] = process.argv.slice(2);
const { chromium } = createRequire(join(process.env.PLAYWRIGHT, '/'))('playwright-core');
mkdirSync(to, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.SHELL_BIN });
const page = await browser.newPage();

// The box of everything visible, in pixels of a w x h drawing. Runs in the browser.
async function inkBox([svg, w, h]) {
  const img = new Image();
  img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg)));
  await img.decode();
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d');
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 24) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
  return [x0, y0, x1, y1];
}

for (const file of readdirSync(from).filter((f) => f.endsWith('.svg'))) {
  const svg = readFileSync(join(from, file), 'utf8')
    .replace(/<\?xml[\s\S]*?\?>\s*/, '').replace(/<!DOCTYPE[\s\S]*?>\s*/, '').replace(/<metadata[\s\S]*?<\/metadata>/, '').replace(/<title>[\s\S]*?<\/title>/, '')
    .replace(/<sodipodi:namedview[\s\S]*?(\/>|<\/sodipodi:namedview>)/, '').replace(/<!-- (Generator|Created)[\s\S]*?-->\s*/g, '')
    .replace(/\s(inkscape|sodipodi):[\w-]+="[^"]*"/g, '').replace(/\sxmlns:(dc|cc|rdf|svg|sodipodi|inkscape)="[^"]*"/g, '');
  const tag = svg.match(/<svg[\s\S]*?>/)[0], attr = (k) => tag.match(new RegExp(`\\s${k}="([^"]+)"`))?.[1];
  const [x, y, w, h] = attr('viewBox')?.trim().split(/[\s,]+/).map(Number) || [0, 0, parseFloat(attr('width')), parseFloat(attr('height'))];
  const bare = tag.replace(/\s(width|height|viewBox|style|enable-background|overflow|preserveAspectRatio|x|y)="[^"]*"/g, '');
  const draw = (box, extra = '') => svg.replace(tag, bare.replace(/>$/, ` viewBox="${box.map((n) => +n.toFixed(3)).join(' ')}"${extra}>`));

  const k = 1400 / Math.max(w, h), pw = Math.ceil(w * k), ph = Math.ceil(h * k);
  const [x0, y0, x1, y1] = await page.evaluate(inkBox, [draw([x, y, w, h], ` width="${pw}" height="${ph}"`), pw, ph]);
  if (x1 <= x0) { console.error(`${file}: nothing visible, skipped`); process.exitCode = 1; continue; }
  const inkW = (x1 - x0) / k, ratio = (x1 - x0) / (y1 - y0);
  const drawn = Math.min(MAX[0], MAX[1] * ratio, Math.sqrt(AREA * ratio)), unit = inkW / drawn;
  const cx = x + (x0 + x1) / 2 / k, cy = y + (y0 + y1) / 2 / k;
  writeFileSync(join(to, file), draw([cx - PLATE[0] / 2 * unit, cy - PLATE[1] / 2 * unit, PLATE[0] * unit, PLATE[1] * unit]).trim() + '\n');
  console.log(`${file.padEnd(22)} ${drawn.toFixed(0)} x ${(drawn / ratio).toFixed(0)} on ${PLATE.join(' x ')}`);
}
await browser.close();
