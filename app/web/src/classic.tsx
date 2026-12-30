/** Today's app, as it was: its styles come in only when it is the one that opens. */
import "./styles/tokens.css";
import "./styles/redesign-tokens.css";
import "./styles/app.css";
// Every rule inside is scoped under `.voice` (or the call-log card, which only
// renders for a message carrying meta.voiceSession), so with voice mode off
// this stylesheet cannot match anything in the rendered app.
import "./styles/voice.css";
import "./styles/feed.css";
import "./styles/schedule.css";
import "./components/search/search-card.css";
import "./redesign/shell.css";
import "./redesign/messages.css";
import "./redesign/call.css";
import "./styles/voice-reference.css";
import "./redesign/media.css";
import "./redesign/pages.css";
import "./redesign/type-final.css";
import "./components/studio/studio-card.css";
import App from "./App";
import { initTheme } from "./theme";

initTheme();
export default App;
