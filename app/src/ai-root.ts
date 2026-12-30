import { homedir } from "os";
import { resolve } from "path";

/**
 * The AHI runtime root: agents' souls and memory, mission control, skills, state and logs.
 * AHI Setup points AHI_AI_ROOT at the hidden OS folder of the home it made (<home>/AHI_OS);
 * an existing install keeps ~/ai.
 */
export const AI_ROOT = resolve(process.env.AHI_AI_ROOT || resolve(homedir(), "ai"));

/** A path in the hidden OS folder (foreman/…, mission-control/…). An installed AHI names that folder in AHI_AI_ROOT,
 * and its HOME is the brain's sign-in folder, so the home folder is only right for a server run by hand. */
export const osPath = (rel: string): string =>
  process.env.AHI_AI_ROOT ? resolve(process.env.AHI_AI_ROOT, rel) : resolve(homedir(), "AHI/AHI_OS", rel);
