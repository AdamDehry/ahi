/** The check in front of the turns, as every real gateway has it, for tests that start one without the rest of the app. Imported once the folders are set. */
import { AskGate } from "../../src/app-next/gate.js";
import { setAskGate } from "../../src/app-next/turn.js";

export const withCheck = (): void => setAskGate(new AskGate({ notify() {}, push() {}, resume() {}, user: () => null, passkeys: null, setting: () => ({ perm: "act", runtime: "claude" }), wrote: async () => false, url: () => "http://127.0.0.1:9/" } as never));
