/**
 * Apps that connect with one approval. Each publishes a sign-in for agent tools (an MCP server with OAuth) that
 * lets this gateway introduce itself, so nobody registers anything first. `rule` is what the provider says
 * about who may connect and where it was read; an app whose provider admits only named clients is not in here
 * (Figma: catalogue only. Dropbox: a trusted set. Vercel and Canva: not settled by their pages).
 *
 * Slack, Google Drive and Google Calendar use the same road but need a client registered once by the owner:
 * until its id and secret are set they are listed as needing that setup. One Google client serves Gmail
 * (src/gmail/) and these two, under either pair of names.
 */
interface SettingNames { id: string; secret: string }
export const GOOGLE: SettingNames[] = [{ id: "GOOGLE_OAUTH_CLIENT_ID", secret: "GOOGLE_OAUTH_CLIENT_SECRET" }, { id: "APP_CONNECT_GOOGLE_ID", secret: "APP_CONNECT_GOOGLE_SECRET" }];
const SLACK: SettingNames[] = [{ id: "APP_CONNECT_SLACK_ID", secret: "APP_CONNECT_SLACK_SECRET" }];
/** The client registered for one of these, or null while there is none. */
export function registered(names: SettingNames[], env: NodeJS.ProcessEnv = process.env): { id: string; secret: string } | null {
  for (const n of names) {
    const id = env[n.id]?.trim(), secret = env[n.secret]?.trim();
    if (id && secret) return { id, secret };
  }
  return null;
}
export interface CatalogApp {
  id: string;
  name: string;
  /** What is in it, under the name. */
  sub: string;
  /** Whose page opens. */
  host: string;
  url: string;
  /** Whose word its sign-in is, and the only addresses a key or an approval is ever sent to. Read with `rule`. */
  issuer: string;
  doors: string[];
  /** What he allows, in plain words, before he goes there. */
  asks: string[];
  rule: { read: string; says: string; at: string };
  /** A client registered beforehand: the names of its settings, first pair that is whole. */
  client?: SettingNames[];
  scope?: string;
  /** Extra words on the way to its page. */
  params?: Record<string, string>;
}

const READ = "2026-12-28";
export const CATALOG: CatalogApp[] = [
  { id: "notion", name: "Notion", sub: "Pages and databases", host: "notion.com", url: "https://mcp.notion.com/mcp", issuer: "https://mcp.notion.com", doors: ["mcp.notion.com"], asks: ["Read the pages you can see there", "Add or change pages when you say yes"], rule: { read: READ, says: "Open to any client; connecting as the workspace's owner approves it.", at: "developers.notion.com/guides/mcp/build-mcp-client" } },
  { id: "todoist", name: "Todoist", sub: "Tasks and lists", host: "todoist.com", url: "https://ai.todoist.net/mcp", issuer: "https://todoist.com", doors: ["todoist.com"], asks: ["See your tasks and lists", "Add or finish tasks when you say yes"], rule: { read: READ, says: "Registers clients by itself; no list of admitted clients is published.", at: "ai.todoist.net/.well-known, github.com/Doist/todoist-mcp" } },
  { id: "calendly", name: "Calendly", sub: "Bookings", host: "calendly.com", url: "https://mcp.calendly.com", issuer: "https://calendly.com", doors: ["calendly.com"], asks: ["See your event types and bookings", "Offer or change times when you say yes"], rule: { read: READ, says: "Any client that registers itself; custom clients are described.", at: "developer.calendly.com/calendly-mcp-server" } },
  { id: "airtable", name: "Airtable", sub: "Tables and records", host: "airtable.com", url: "https://mcp.airtable.com/mcp", issuer: "https://airtable.com/oauth2/v1", doors: ["airtable.com"], asks: ["Read the bases you can see there", "Add or change records when you say yes"], rule: { read: READ, says: "Self-registration works on every plan.", at: "support.airtable.com/docs/using-the-airtable-mcp-server" } },
  { id: "clickup", name: "ClickUp", sub: "Tasks and docs", host: "clickup.com", url: "https://mcp.clickup.com/mcp", issuer: "https://mcp.clickup.com", doors: ["mcp.clickup.com"], asks: ["See your tasks and docs", "Add or change them when you say yes"], rule: { read: READ, says: "Self-registration is supported on every plan.", at: "developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server" } },
  { id: "granola", name: "Granola", sub: "Meeting notes", host: "granola.ai", url: "https://mcp.granola.ai/mcp", issuer: "https://mcp-auth.granola.ai", doors: ["mcp-auth.granola.ai"], asks: ["Read your meeting notes", "File notes when you say yes"], rule: { read: READ, says: "The client registers itself; no id or secret is needed.", at: "docs.granola.ai/help-center/sharing/integrations/mcp" } },
  { id: "slack", name: "Slack", sub: "Messages and channels", host: "slack.com", url: "https://mcp.slack.com/mcp", issuer: "https://mcp.slack.com", doors: ["mcp.slack.com", "slack.com"], asks: ["Read the channels you are in", "Post when you say yes"], rule: { read: READ, says: "Needs one Slack app of our own, registered once.", at: "docs.slack.dev/ai/slack-mcp-server" }, client: SLACK },
  { id: "gdrive", name: "Google Drive", sub: "Files and folders", host: "accounts.google.com", url: "https://drivemcp.googleapis.com/mcp/v1", issuer: "https://accounts.google.com", doors: ["accounts.google.com", "oauth2.googleapis.com"], asks: ["Read the files in your Drive", "Save new files when you say yes"], rule: { read: READ, says: "Needs our own Google client with the Drive service switched on.", at: "developers.google.com/workspace/guides/configure-mcp-servers" }, client: GOOGLE, scope: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file", params: { access_type: "offline", prompt: "consent" } },
  { id: "gcal", name: "Google Calendar", sub: "Your Google events", host: "accounts.google.com", url: "https://calendarmcp.googleapis.com/mcp/v1", issuer: "https://accounts.google.com", doors: ["accounts.google.com", "oauth2.googleapis.com"], asks: ["See your events", "Add or move events when you say yes"], rule: { read: READ, says: "Needs our own Google client with the Calendar service switched on.", at: "developers.google.com/workspace/calendar/api/guides/configure-mcp-server" }, client: GOOGLE, scope: "https://www.googleapis.com/auth/calendar.events", params: { access_type: "offline", prompt: "consent" } },
];
