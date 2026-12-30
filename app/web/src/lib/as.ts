import { getState } from "../store";
import { recheckSession } from "./outbox";

/** The gateway's answer when the browser is signed in as somebody else than the page believes. */
export const WRONG_USER_STATUS = 412;
/**
 * A request that says who this page believes is signed in. When it is somebody else by now nothing is done or comes back, and it is asked who.
 * Encoded: a header takes no letter outside Latin-1, and a person's id is their name, in any language.
 */
export async function fetchAs(url: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const as = getState().user?.userId;
  const res = await fetchImpl(url, { ...init, headers: { ...(as ? { "X-AHI-As": encodeURIComponent(as) } : {}), ...(init.headers as Record<string, string> | undefined) } });
  if (res.status === WRONG_USER_STATUS) recheckSession();
  return res;
}
