/**
 * What Michael is told each turn about the vault (claude-invoke.ts adds it
 * beside the bills hint). The hint carries HOW to read, never the picture
 * itself: every turn's system prompt lands in a session transcript, and the
 * transcript corpus is a retrieval surface. Balances enter a
 * transcript only when the owner asks and Michael runs the tool.
 */
import { ownerUserId } from "../users.js";
import { agentScript } from "../agent-scripts.js";
import { isPerson } from "../person-names.js";

export function vaultAgents(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.VAULT_AGENTS ?? "michael").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function vaultOwners(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.VAULT_OWNERS ?? ownerUserId()).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** Whose picture the agents' tool reads. It cannot say who is asking, so with more than one owner it is closed: one of them would be given the other's. */
export const vaultServiceOwner = (owners = vaultOwners()): string | null => (owners.length === 1 ? owners[0] : null);

export const vaultTool = (): string => agentScript("vault.mjs");

export function vaultAgentHint(bot: string, userId: string | null | undefined, userName: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!isPerson(userId)) return "";
  if (!vaultAgents(env).includes(bot.toLowerCase()) || vaultServiceOwner(vaultOwners(env)) !== userId) return "";
  if (!env.VAULT_SERVICE_TOKEN) return ""; // the tool speaks to the gateway with it; without one there is nothing to run
  const tool = vaultTool();
  return [
    `[VAULT — ${userName}'s financial picture, read-only, in the AHI app's Vault tab]`,
    `When ${userName} asks about balances, debts, rates, minimums, what moved, or anything the payoff plan needs, answer from the vault — run the tool, do not guess and do not ask them to open the tab:`,
    `  ${tool} summary        where they stand in one total, then each owner alone: assets, liabilities, net, the most expensive debts, cash-flow pressure, staleness`,
    `  ${tool} picture        the full masked picture as JSON (accounts grouped by owner with as-of, source, confidence)`,
    `  ${tool} plan           every liability with balance, rate, minimum and owner — the payoff plan's input, one call`,
    `  ${tool} flags          what needs them (a balance that moved, a feed that stopped, a new tradeline)`,
    `  ${tool} refresh        pull every connected feed now (otherwise weekly)`,
    `  ${tool} goal           what they are working toward, how far they are, and the short list the app shows them`,
    `  ${tool} suggest --text "…" --why "…"   put one thing worth doing with the money on that list (a real one, from their figures; at most three show)`,
    `One total is right for "where do I stand": their own money and their business together, cash against debts, the way "summary" says it first. Everywhere else owners stay apart: you, your business, shared, unknown. Say which owner a number belongs to. "look-through" adds only a documented entity share, and it is always labelled.`,
    `The only write from chat is a figure ${userName} dictates (a property value, a vehicle, a balance read off a statement):`,
    `  ${tool} say --owner owner --name "Home value" --amount 100000 --as-of 2026-01-01 [--kind real_estate|vehicle|entity_share|crypto_holding|contingent|other] [--side asset|liability] [--note "…"]`,
    `  ${tool} say --account <id> --amount 1000 --as-of 2026-01-01      (an existing account's balance)`,
    `It is recorded as "the owner said, via Michael, <date>". Nothing else is writable from here; connecting an account and revealing a full number need their fingerprint in the app.`,
    `Never ask for, repeat or write down a full account number, SSN, date of birth or routing number. Last four digits only, and only when they need them to tell accounts apart.`,
  ].join("\n");
}
