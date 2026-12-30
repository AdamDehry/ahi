/** How an agent runs one of the small programs that ship beside the server (app/scripts): its folder is not where a turn runs. */
import { resolve } from "node:path";

const WINDOWS = process.platform === "win32";
/** Inside double quotes bash and PowerShell act on these, and in single quotes, which would stop them, cmd acts on & and |: no form is safe in all three. */
const NO_FORM = /["`\\]|\$(?:[({$?^!#@*:-]|[^\x00-\x7f])/;
const MOVE = "AHI cannot work from the folder it is in: the folder's name has a backtick (`), or a dollar sign ($) with a bracket or another sign after it, and on Windows no command with that name in it is safe. Move AHI to a folder without those characters.";
/**
 * A path, or any word that is not ours, as it must stand in a command line an agent is given: whatever is in it, it
 * stays one word and nothing in it is worked out.
 *
 * On Windows nobody knows which shell the agent has: cmd, PowerShell or bash. Only double quotes mean the same in all
 * three, and even inside those cmd fills in %NAME% and the other two $NAME. So the name is taken apart: "%"N"AME%"
 * is no name to any of them, and one word again once the quotes are gone. A Windows path starts with a plain letter,
 * which PowerShell needs. A word with no safe form is refused: no line is written for it (folderRefused).
 */
export function shellWord(word: string, windows = WINDOWS): string {
  if (!windows) return /^[\w./:@%+=,-]+$/.test(word) ? word : /["$`\\!]/.test(word) ? `'${word.replaceAll("'", `'\\''`)}'` : `"${word}"`;
  if (/^[\w./:+-]+$/.test(word)) return word;
  if (NO_FORM.test(word)) throw new Error(MOVE);
  if (!/[$%]\w/.test(word)) return `"${word}"`;
  const plain = /^[\w./:+-]*/.exec(word)![0];
  return `${plain}"${word.slice(plain.length).replace(/([$%])(\w)/g, '$1"$2"')}"`.replace(/""$/, "");
}
/** With forward slashes, which Windows takes too. */
export const shellPath = (path: string, windows = WINDOWS): string => shellWord(windows ? path.replace(/\\/g, "/") : path, windows);
/** Why AHI cannot run from these folders, in one sentence for whoever started it; null when it can. */
export const folderRefused = (folders: string[], windows = WINDOWS): string | null => (windows && folders.some((f) => NO_FORM.test(f.replace(/\\/g, "/"))) ? MOVE : null);
export const agentScript = (name: string): string => `node ${shellPath(resolve(import.meta.dirname, "../scripts", name))}`;
/** What somebody wrote, handed to one of our scripts: as it is where every shell leaves it alone, otherwise as --name64, which has nothing in it to leave alone. */
export const shellText = (name: string, text: string): string => (/["$`\\!%\r\n]/.test(text) ? `--${name}64 ${Buffer.from(text).toString("base64").replace(/=+$/, "")}` : `--${name} "${text}"`);
