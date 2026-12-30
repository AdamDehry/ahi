/**
 * A QR code for one short address: version 4 (33 squares), level L, bytes, up to 78 of them. One size is all the
 * app needs, so there is no table of forty versions here. Answers rows of true (dark) and false, or null when too long.
 */
const N = 33, DATA = 80, EC = 20;
export function qr(text: string): boolean[][] | null {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > DATA - 2) return null;
  // The bits: byte mode, length, the bytes, an end mark, then the standard filling.
  const bits: number[] = [];
  const put = (v: number, n: number) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4);
  put(bytes.length, 8);
  bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, DATA * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < DATA; pad ^= 0xec ^ 0x11) data.push(pad);
  const all = [...data, ...remainder(data)];

  const m: Array<Array<boolean | null>> = Array.from({ length: N }, () => Array<boolean | null>(N).fill(null));
  const set = (r: number, c: number, v: boolean) => { if (r >= 0 && c >= 0 && r < N && c < N) m[r][c] = v; };
  for (const [r0, c0] of [[0, 0], [0, N - 7], [N - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) {
    const d = Math.max(Math.abs(r - 3), Math.abs(c - 3));
    set(r0 + r, c0 + c, d !== 2 && d !== 4);
  }
  for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(26 + r, 26 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  for (let i = 8; i < N - 8; i++) m[6][i] = m[i][6] = i % 2 === 0;
  // What reads it: level L, mask 0, with its own check bits (a fixed value for this one kind).
  const fmt = 0b111011111000100, f = (i: number) => ((fmt >> i) & 1) === 1;
  for (let i = 0; i < 15; i++) {
    set(i < 6 ? i : i < 8 ? i + 1 : N - 15 + i, 8, f(i));
    set(8, i < 8 ? N - 1 - i : i < 9 ? 7 : 14 - i, f(i));
  }
  set(N - 8, 8, true);
  let k = 0;
  for (let right = N - 1; right > 0; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let v = 0; v < N; v++) for (const c of [right, right - 1]) {
      const r = up ? N - 1 - v : v;
      if (m[r][c] !== null) continue;
      const bit = k < all.length * 8 && ((all[k >> 3] >> (7 - (k & 7))) & 1) === 1;
      k++;
      m[r][c] = bit !== ((r + c) % 2 === 0);
    }
  }
  return m as boolean[][];
}
function remainder(data: number[]): number[] {
  const mul = (a: number, b: number) => { let r = 0; for (let i = 7; i >= 0; i--) { r = (r << 1) ^ ((r >> 7) * 0x11d); r ^= ((b >> i) & 1) * a; } return r; };
  const gen = Array<number>(EC).fill(0);
  gen[EC - 1] = 1;
  for (let i = 0, root = 1; i < EC; i++, root = mul(root, 2)) for (let j = 0; j < EC; j++) gen[j] = mul(gen[j], root) ^ (gen[j + 1] ?? 0);
  const out = Array<number>(EC).fill(0);
  for (const b of data) { const f = b ^ out.shift()!; out.push(0); gen.forEach((g, i) => void (out[i] ^= mul(g, f))); }
  return out;
}
