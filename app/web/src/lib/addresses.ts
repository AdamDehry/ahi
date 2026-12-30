/** Finding web addresses, and files on this server, inside words people and agents write. */
/** With http in front, or a bare name under an ending people use. Never the second half of an email address or of a path. */
const WEB = /(?<![\w@./~-])(?:https?:\/\/[^\s<>"'`]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|app|io|dev|ai|co|us|gov|edu)(?![\w@-]|\.\w)(?:[/?#][^\s<>"'`]*)?)/gi;
/** The full stop, comma or bracket after an address belongs to the sentence. */
function trim(url: string): string {
  let u = url.replace(/[.,;:!?*_…]+$/, "");
  for (const [open, close] of ["()", "[]"]) while (u.endsWith(close) && u.split(close).length > u.split(open).length) u = u.slice(0, -1).replace(/[.,;:!?*_…]+$/, "");
  return u;
}
const reads = (href: string) => { try { return !!new URL(href); } catch { return false; } };
export function addresses(text: string): Array<{ at: number; said: string; href: string }> {
  return [...text.matchAll(WEB)].map((m) => ({ at: m.index, said: trim(m[0]) })).map((x) => ({ ...x, href: /^https?:/i.test(x.said) ? x.said : `https://${x.said}` })).filter((x) => reads(x.href));
}
/**
 * An address in short, for a line of words. The site it really goes to is always there and never cut: whatever stands
 * before an @ is left out ("bank.com@evil.com" goes to evil.com), and only what comes after the site is shortened.
 */
export function brief(said: string, href: string): string {
  let site = "";
  try { site = new URL(href).host.replace(/^www\./, ""); } catch { return said; }
  const rest = said.replace(/^https?:\/\//i, "").replace(/^[^/?#\\]*/, "").replace(/\/$/, ""), room = Math.max(12, 60 - site.length);
  return site + (rest.length > room ? `${rest.slice(0, room - 1)}…` : rest);
}
/** Pages, PDFs and pictures named by their full address on this server; one with spaces in it only inside code marks. */
const PATHS = /`((?:~|\/home|\/mnt)\/[^`\n]+?\.(?:html?|pdf|png|jpe?g|webp|gif))`|(?<![\w./~:-])((?:~|\/home|\/mnt)\/[^\s<>"'`)\]]+?\.(?:html?|pdf|png|jpe?g|webp|gif))(?![\w/-]|\.\w)/gi;
export const filePaths = (text: string): string[] => [...new Set([...text.matchAll(PATHS)].map((m) => m[1] ?? m[2]))].slice(0, 6);
