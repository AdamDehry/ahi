/**
 * What a brain starts before each tool. The check itself (ask-gate.mjs) runs in a process of its own, with a limit
 * on its memory and on its time, and only an answer it finished counts. Every other end is exit 2, the one code each
 * brain reads as no: a check that is not there, does not load, breaks, runs out of memory or does not come to an end.
 *
 * Not a thread: one that runs out of memory can take the whole process with it, and then the code is another one.
 * So this file does nothing that can fail in the same way, and brings in nothing of ours.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

const READING_MS = 30_000, MEMORY_MB = 512;
// Whoever starts this gives up waiting after ten minutes and some then let the tool run, so the no comes first.
const WHOLE_MS = 590_000;
// On Windows words are still on their way when write returns. What is not handed over by then never was.
const HANDING_MS = 5_000;

process.exitCode = 2;
let ended = false;
/** The one end there is: from here on no clock and no exit of the check says a second thing. Words that do not arrive are a no. */
const end = (code, to, words) => {
  if (ended) return;
  ended = true;
  setTimeout(() => process.exit(2), HANDING_MS);
  to.write(words, (err) => process.exit(err ? 2 : code));
};
const no = (why) => end(2, process.stderr, `${why}, so this did not run.`);
process.on("uncaughtException", () => process.exit(2));

const check = fork(fileURLToPath(new URL("ask-gate.mjs", import.meta.url)), process.argv.slice(2), { execArgv: [`--max-old-space-size=${MEMORY_MB}`], stdio: ["inherit", "ignore", "ignore", "ipc"], windowsHide: true });
process.on("exit", () => check.kill("SIGKILL"));
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => process.exit(2));

const slow = () => no("The permission check took too long on this (smaller steps are read faster)");
setTimeout(slow, WHOLE_MS);
// Runs while the check reads, and not while the owner is being asked.
let reading = setTimeout(slow, READING_MS);
check.on("message", (m) => {
  clearTimeout(reading);
  if (typeof m?.answer === "string") return end(0, process.stdout, m.answer);
  if (m?.broke) return no(`The permission check could not be reached (${m.broke})`);
  if (m?.asking !== true) reading = setTimeout(slow, READING_MS);
});
check.on("error", () => no("The permission check could not be started"));
check.on("exit", () => no("The permission check broke off on this"));
