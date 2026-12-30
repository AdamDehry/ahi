/**
 * The guard on everything the gateway fetches from the public internet: the search
 * card's pictures, "Attach", and the panel's reader (browser/road.ts does the fetching).
 *
 * Why a proxy at all: the app's CSP is `img-src 'self' data: blob:`, and the
 * picture URLs come from strangers' pages. The gateway fetches them instead,
 * which also keeps the owner's address off those servers.
 *
 * Why this is careful: a proxy is a request-forgery vector. The routes only
 * ever hand it URLs that are stored on one of the user's own search cards
 * (never a URL from the query string), and this file then refuses anything
 * that is not plain http(s) on 80/443 to a PUBLIC address. The address check
 * runs inside the socket's own DNS lookup, so the address it checks is the
 * address it connects to (no rebinding between check and connect), and it
 * runs again on every redirect hop.
 */
import { lookup as dnsLookup, type LookupAddress } from "dns";
import { BlockList, isIP } from "net";

// Two lists: Node's BlockList also matches an IPv4 address against IPv6
// rules (as ::ffff:a.b.c.d), so one list with a v4-mapped rule would refuse
// every IPv4 address on the internet.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24], // 6to4 relays
  ["168.63.129.16", 32], // Azure answers its machines' own questions here, on an address that looks public
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) blocked4.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["::", 96], // an IPv4 address written the old way
  ["64:ff9b::", 96], // NAT64 well-known: embeds an IPv4 — blocked whole rather than re-checked
  ["64:ff9b:1::", 48], // NAT64 local-use
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10], // site-local (deprecated, still routable inside some networks)
  ["2002::", 16], // 6to4: embeds an IPv4 address we would not otherwise check
  ["2001::", 23], // Teredo (same) and the other special uses beside it
  ["3fff::", 20],
  ["5f00::", 16],
  ["ff00::", 8],
] as const) blocked6.addSubnet(net, bits, "ipv6");

/** "::ffff:7f00:1" / "::ffff:127.0.0.1" → "127.0.0.1"; else null. */
function v4Mapped(addr: string): string | null {
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (dotted) return dotted[1];
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(addr);
  if (!hex) return null;
  const hi = parseInt(hex[1], 16);
  const lo = parseInt(hex[2], 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

export function isPublicAddress(addr: string): boolean {
  const fam = isIP(addr);
  if (fam === 4) return !blocked4.check(addr, "ipv4");
  if (fam === 6) {
    const mapped = v4Mapped(addr);
    if (mapped) return isIP(mapped) === 4 && !blocked4.check(mapped, "ipv4");
    return !blocked6.check(addr, "ipv6");
  }
  return false;
}

export class FetchRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FetchRefused";
  }
}

/** URL gate before any socket: scheme, port, no credentials, no bare IP that is private. */
export function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused("not a URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new FetchRefused("only http(s)");
  if (url.username || url.password) throw new FetchRefused("credentials in URL");
  if (url.port && url.port !== "80" && url.port !== "443") throw new FetchRefused("non-standard port");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) throw new FetchRefused("private address");
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new FetchRefused("local host name");
  return url;
}

/** DNS lookup that refuses to hand the socket a non-public address. */
export function guardedLookup(
  hostname: string,
  options: object,
  cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...(options as object), all: true }, (err, addresses) => {
    if (err) return cb(err, "", 0);
    const list = (addresses as LookupAddress[]).filter((a) => isPublicAddress(a.address));
    if (!list.length) return cb(Object.assign(new Error("refused: private address"), { code: "EREFUSED" }), "", 0);
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

export interface FetchedImage {
  bytes: Buffer;
  mime: string;
  /** Final URL after redirects (for the saved file's name). */
  url: string;
}
