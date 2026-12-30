/** The live call as the screens around it see it. The call itself runs in call.tsx, which writes this. */
import type { VoiceLayerApi } from "../lib/voicelayer";

export interface CallView {
  bot: string;
  /** connecting, listening, thinking, speaking, standby, reconnecting, failed, ended */
  state: string;
  size: "bar" | "full" | "pill";
  captions: boolean;
  api: VoiceLayerApi & { transport: "elevenlabs" | "native" };
}
let view: CallView | null = null;
export const callView = () => view;
export const setCallView = (v: CallView | null) => void (view = v);
