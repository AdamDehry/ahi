import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { fetchAs } from "./as";
import { getHeld, heldAt, heldGeneration, setHeld } from "./held";

/**
 * usePanelFeed — one panel's read, Builds (#3) and WhatsApp (#5) alike.
 *
 * Keeps the LAST GOOD payload when a fetch fails (design C19: old truth,
 * labelled as old, beats a blank screen) and reloads when the app comes back
 * to the foreground, the way ReviewList does. Memory only: it never touches
 * the localStorage snapshot (lib/cache.ts) — customer data must not land
 * there. The last good payload per URL is held for the session (lib/held.ts),
 * so a panel opened again shows at once and refreshes behind. `hold: false`
 * is for a read that hands something over only once.
 */
export interface PanelFeed<T> {
  data: T | null;
  /** When `data` was fetched (ms). */
  lastGoodAt: number | null;
  /** The last fetch failed — `data` (if any) is stale. */
  error: string | null;
  loading: boolean;
  reload: () => void;
}

export function usePanelFeed<T>(url: string | null, rev = 0, hold = true): PanelFeed<T> {
  const heldFor = hold ? url : null;
  const [data, setData] = useState<T | null>(() => (heldFor ? getHeld<T>(heldFor) ?? null : null));
  const [lastGoodAt, setLastGoodAt] = useState<number | null>(() => (heldFor ? heldAt(heldFor) : null));
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(() => {
    if (!url) return;
    const mine = ++seq.current;
    const asked = heldGeneration();
    setLoading(true);
    fetchAs(url, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 401 ? t("builds.signedOut") : `HTTP ${res.status}`);
        return (await res.json()) as T;
      })
      .then((json) => {
        // An answer from before a sign-out or a change of user is not this user's: neither kept nor shown.
        if (asked !== heldGeneration()) return;
        if (hold) setHeld(url, json);
        if (mine !== seq.current) return;
        setData(json);
        setLastGoodAt(Date.now());
        setError(null);
      })
      .catch((err: unknown) => {
        if (mine !== seq.current) return;
        setError(err instanceof Error && err.message ? err.message : t("ops.cantReachGateway"));
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false);
      });
  }, [url, hold]);

  const shownFor = useRef(url);
  useEffect(() => {
    if (shownFor.current === url) return;
    shownFor.current = url;
    // A different panel/item: never the old payload under the new heading. What is held for the new one, or nothing.
    setData(heldFor ? getHeld<T>(heldFor) ?? null : null);
    setLastGoodAt(heldFor ? heldAt(heldFor) : null);
    setError(null);
  }, [url, heldFor]);

  useEffect(reload, [reload, rev]);

  useEffect(() => {
    const onVis = () => document.visibilityState === "visible" && reload();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [reload]);

  return { data, lastGoodAt, error, loading, reload };
}
