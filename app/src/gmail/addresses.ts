/** Reading a line of mail addresses: the one reader for what the app fills in (web/src/next/inbox.tsx) and for what the server sends. */
const ONE = /^(?:(?:"(?:[^"\\]|\\.)*"|[^<>"@]*)\s*<\s*([^\s<>]+)\s*>|([^\s<>]+))$/;
export const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
/** The addresses in a line of them, lower case, each read whole. `odd`: the pieces that are not one. */
export function addressesIn(v: string): { list: string[]; odd: string[] } {
  const list: string[] = [], odd: string[] = [];
  for (const piece of (v.match(/(?:"(?:[^"\\]|\\.)*"|<[^>]*>|[^,;"<]|["<])+/g) ?? []).map((x) => x.trim()).filter(Boolean)) {
    const m = ONE.exec(piece), a = (m?.[1] ?? m?.[2] ?? "").toLowerCase();
    if (!ADDRESS.test(a)) odd.push(piece);
    else if (!list.includes(a)) list.push(a);
  }
  return { list, odd };
}
