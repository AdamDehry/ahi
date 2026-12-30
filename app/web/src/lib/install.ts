/** The browser's own offer to install the app, kept until he asks for it. Loaded first: the offer comes once, early. */
interface Offer extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> }
let offer: Offer | null = null;
const told = new Set<() => void>();
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  offer = e as Offer;
  told.forEach((f) => f());
});
addEventListener("appinstalled", () => {
  offer = null;
  told.forEach((f) => f());
});
export const onInstall = (fn: () => void) => void told.add(fn);
export const installed = () => matchMedia("(display-mode: standalone), (display-mode: window-controls-overlay)").matches || (navigator as { standalone?: boolean }).standalone === true;
export const canInstall = () => !!offer;
export async function install(): Promise<boolean> {
  if (!offer) return false;
  const o = offer;
  await o.prompt();
  const yes = (await o.userChoice).outcome === "accepted";
  if (yes) offer = null;
  return yes;
}
