// The AHI icon set, from its vector files (scripts/original/): petrol lettering with a round dot, on cream.
// Writes public/<set>/, AHI Setup's own two, and favicon.ico, the one address a browser asks for by itself. The icons of the version
// before keep their old addresses: an installed app goes on asking for them until it has read the new manifest.
// Run: node scripts/gen-icons.mjs
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { IPHONES, SET, still } from "./startup.mjs";

const HERE = dirname(fileURLToPath(import.meta.url)), PUBLIC = resolve(HERE, "../public"), OUT = join(PUBLIC, SET);
const GROUND = "#fffbf1";
const art = (name) => readFileSync(join(HERE, "original", `${name}.svg`));
const at = (svg, px) => sharp(svg).resize(px, px).png({ compressionLevel: 9 });

mkdirSync(OUT, { recursive: true });
for (const px of [192, 512]) await at(art("icon"), px).removeAlpha().toFile(join(OUT, `icon-${px}.png`));
await at(art("icon"), 180).removeAlpha().toFile(join(OUT, "touch-180.png"));
await at(art("mono"), 512).toFile(join(OUT, "mono-512.png"));
// The small mark in Android's status bar is drawn from the shape alone, so it fills its square and is white.
const badge = await sharp(await sharp(art("mono")).trim().png().toBuffer()).resize(88, 88, { fit: "contain", background: "#0000" }).extend({ top: 4, bottom: 4, left: 4, right: 4, background: "#0000" }).negate({ alpha: false }).png().toBuffer();
writeFileSync(join(OUT, "badge-96.png"), badge);
copyFileSync(join(HERE, "original", "tab.svg"), join(OUT, "tab.svg"));
const tab = await at(art("tab"), 32).removeAlpha().toBuffer();
writeFileSync(join(OUT, "tab-32.png"), tab);
writeFileSync(join(PUBLIC, "favicon.ico"), pngToIco(tab, 32));
// An iPhone shows one still while the app starts: the first frame of the opening, the lettering on flat cream at the same size (104 points).
for (const phone of IPHONES) {
  const [w, h, x] = phone, tile = await at(art("mark"), 104 * x).toBuffer();
  await sharp({ create: { width: w * x, height: h * x, channels: 3, background: GROUND } }).composite([{ input: tile }]).png({ compressionLevel: 9, palette: true }).toFile(join(PUBLIC, still(phone)));
}

// AHI Setup, on a computer: the installer's and the window's icon, and the small one by the clock. A computer puts no
// shape around an icon, so this tile has its own corners and an edge that shows on white.
const SETUP = resolve(HERE, "../../onboarding");
const tile = async (px, letters, edge, file) => {
  const card = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}"><rect x="${edge / 2}" y="${edge / 2}" width="${px - edge}" height="${px - edge}" rx="${px * 0.22}" fill="${GROUND}" stroke="#e7e2d6" stroke-width="${edge}"/></svg>`);
  const cropped = await sharp(await at(art("mark"), 1024).toBuffer()).trim().toBuffer(), mark = await sharp(cropped).resize({ width: Math.round(px * letters) }).toBuffer();
  await sharp(card).composite([{ input: mark }]).png({ compressionLevel: 9 }).toFile(join(SETUP, file));
};
await tile(512, 0.69, 5, "build/icon.png");
await tile(64, 0.82, 1, "ui/icon.png");

/** A PNG inside an .ico, which every browser reads. */
function pngToIco(png, size) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); // an icon
  head.writeUInt16LE(1, 4); // one picture
  head.writeUInt8(size, 6);
  head.writeUInt8(size, 7);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}
