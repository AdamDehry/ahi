/**
 * Paying a bill: his fingerprint, then his bank's own page. The app holds no way to move money, so what he
 * gets back is the address, the sum to type there, and a note on the bill that he went.
 */
import { nextDue, shownDue, billsToChange, updateBill, type Bill } from "../bills.js";
import type { UserConfig } from "../users.js";
import { vaultServiceOwner, vaultTool } from "../vault/hint.js";
import { VaultStore, vaultRoot } from "../vault/store.js";
import { appLocked } from "../vault/lock.js";
import type { InboxDeps } from "./inbox.js";
import { AppError, StateFile, type Route } from "./kit.js";
import { restrictionAt } from "../review/sacred-time.js";

export function moneyRoutes(on: Route, passkeys: InboxDeps["passkeys"]): void {
  const today = (user: UserConfig) => new Date().toLocaleDateString("en-CA", { timeZone: user.timezone });
  const billOf = (user: UserConfig, body: Record<string, unknown>): Bill => {
    const b = billsToChange(user.userId).bills.find((x) => x.id === String(body.id ?? ""));
    if (!b) throw new AppError(404, "That bill is not here any more.");
    return b;
  };
  // Tied to the bill as he saw it: a sum or a page that changed after he looked asks again.
  const purpose = (b: Bill) => `bill:${b.id}:${b.amount}:${b.link}`;

  /** How he confirms going to his bank: by the passkeys he has, which nothing of Money has to be open for. */
  on("get", "/app/bills/confirm", "user", ({ user }) => ({ finger: (passkeys?.count(user.userId) ?? 0) > 0 }));
  on("post", "/app/bills/pay/challenge", "user", async ({ user, body }) => {
    const b = billOf(user, body);
    if (!passkeys) throw new AppError(404, "Fingerprints are not set up here.");
    const r = (await passkeys.authOptions(user.userId, purpose(b))) as { ok?: boolean; reason?: string };
    if (r.ok === false) throw new AppError(409, r.reason ?? "No fingerprint is set up.");
    return { options: r };
  });
  on("post", "/app/bills/pay", "user", async ({ user, body }) => {
    const b = billOf(user, body), finger = (passkeys?.count(user.userId) ?? 0) > 0;
    if (!b.link) throw new AppError(409, "This bill has no page to pay it from yet.");
    if (finger ? !body.webauthn : body.sure !== true) throw new AppError(403, "Confirm it first.", { code: "confirm", finger });
    if (finger) {
      const p = await passkeys!.verifyAssertion(user.userId, purpose(b), body.webauthn);
      if (!p.ok) throw new AppError(403, p.reason ?? "The fingerprint didn't match.", { code: "fingerprint" });
    }
    return { url: b.link, amount: b.amount, currency: billsToChange(user.userId).settings.currency };
  });
  /** He says it went through: for the due date that stood on the page he paid from, and no other. Midnight may have passed since. */
  on("post", "/app/bills/paid", "user", async ({ user, body }) => {
    const b = billOf(user, body), now = shownDue(b, today(user)), due = typeof body.due === "string" ? body.due : (now ?? today(user));
    if (typeof body.due === "string" && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)) || shownDue(b, due) !== due || !now || due > now)) throw new AppError(409, "This bill has changed since. Close it and open it again.");
    // One later than this is paid already, or this is not the one that was marked: nothing to change.
    if (b.paidFor && (body.undo === true ? b.paidFor !== due : b.paidFor > due)) return { paidFor: b.paidFor };
    const r = await updateBill(user.userId, b.id, { paidFor: body.undo === true ? null : due });
    if (!r.ok) throw new AppError(r.status, r.error);
    return { paidFor: r.bill!.paidFor };
  });
}

const DAY = 86_400_000, told = new StateFile<Record<string, string>>("bill-reminders.json", () => ({}));
/**
 * The reminder he asked for in the bill settings: once for each due date, from 9 in the morning, never over
 * Shabbat or a holiday. The name and the day only; a sum does not belong on a lock screen.
 */
export async function remindBills(users: UserConfig[], send: (userId: string, p: { title: string; body: string; url: string; tag: string }) => Promise<unknown>, at = new Date()): Promise<number> {
  if (restrictionAt(at).restricted) return 0;
  let sent = 0;
  // Each on their own: a file of one that cannot be read keeps nobody else from being reminded.
  const forOne = async (u: UserConfig): Promise<void> => {
    const file = billsToChange(u.userId), before = file.settings.remindDaysBefore;
    if (before === null || Number(at.toLocaleString("en-US", { timeZone: u.timezone, hour: "numeric", hourCycle: "h23" })) < 9) return;
    const today = at.toLocaleDateString("en-CA", { timeZone: u.timezone });
    for (const b of file.bills) {
      const due = b.active ? nextDue(b, today) : null, days = due ? Math.round((Date.parse(due) - Date.parse(today)) / DAY) : 99, key = `${u.userId}:${b.id}`;
      if (!due || days > before || b.paidFor === due || told.read()[key] === due) continue;
      const how = await send(u.userId, { title: `${b.name} is due ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}`, body: b.autopay ? "It is on autopay." : "Open Money to pay it.", url: "/#money/bills", tag: `bill-${b.id}` });
      // Told once a device has it, or the queue for quiet time does. Anything else is tried again at the next look.
      if (how === "failed" || how === "no-devices" || how === "unconfigured") continue;
      told.change((m) => void (m[key] = due));
      sent++;
    }
  };
  for (const u of users) await forOne(u).catch((err) => console.error(`[bills] no reminders for ${u.userId} this time:`, (err as Error).message));
  return sent;
}

/** What a message about the goal carries. The figures stay behind the lock: the agent reads them with its own tool. */
export function describeGoal(user: UserConfig): string | null {
  const store = new VaultStore(user.userId, vaultRoot(user.userId));
  if (store.cipher.locked || !store.exists) return null;
  const g = store.read().goal;
  if (!g) return "No goal is set yet.";
  return `The goal: ${g.name}${g.by ? `, by ${g.by}` : ""}. It counts ${g.counts === "debts" ? "what is owed" : "the cash there is"}.${appLocked(store.root, new Date(), true) ? " Money is locked in the app right now." : ""}${vaultServiceOwner() === user.userId ? `\nRead where it stands before you answer: ${vaultTool()} goal, and the same with plan for each debt with its rate and minimum.` : ""}`;
}
