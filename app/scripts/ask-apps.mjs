/**
 * What in a connected app only looks, for scripts/ask-gate.mjs. This list is all there is to it: an app of our own
 * catalogue (src/connections/catalog.ts), a tool of it, and the fields it may be given. What a tool is called, what the
 * app says about it and what its input looks like count for nothing. Anything not written here is a change: it asks.
 *
 * Each row was read in the app's own published list of tools, and the same list is what the test holds it
 * against (test/fixtures/connected-app-tools.json). Calendly, Airtable, ClickUp, Granola and Slack show their tools only
 * to somebody signed in, so they have no row yet and everything in them asks.
 */
const PAGE = ["pageSize", "pageToken"], ABOUT = ["excludeContentSnippets", "includeExternalityState", "snippetVerbosity"], PART = ["limit", "cursor"], TAGS = ["labels", "labelsOperator"];
export const APP_READS = {
  notion: { "notion-search": ["query", "query_type"], "notion-fetch": ["id"] },
  todoist: {
    "find-tasks": ["searchText", "projectId", "sectionId", "parentId", "responsibleUser", "responsibleUserFiltering", "filter", "filterIdOrName", ...TAGS, ...PART],
    "find-tasks-by-date": ["startDate", "overdueOption", "daysCount", "responsibleUser", "responsibleUserFiltering", ...TAGS, ...PART],
    "find-completed-tasks": ["getBy", "since", "until", "workspaceId", "projectId", "sectionId", "parentId", "responsibleUser", ...TAGS, ...PART],
    "find-projects": ["searchText", "archivedStatus", "folderId", "includeUnjoined", ...PART],
    "find-sections": ["projectId", "searchText", "archivedStatus"],
    "find-comments": ["taskId", "projectId", "commentId", ...PART],
    "find-labels": ["searchText", ...PART],
    "get-overview": ["projectId"],
    "fetch-object": ["type", "id", "includeChildren"],
    "list-workspaces": [], "user-info": [], search: ["query"], fetch: ["id"],
  },
  gdrive: {
    search_files: ["query", "orderBy", "includeRichMetadata", ...ABOUT, ...PAGE],
    list_recent_files: ["orderBy", ...ABOUT, ...PAGE],
    get_file_metadata: ["fileId", "includeRichMetadata", ...ABOUT],
    read_file_content: ["fileId", "includeComments"],
    download_file_content: ["fileId", "exportMimeType", "revisionId"],
    get_file_permissions: ["fileId"], list_file_revisions: ["fileId"],
    list_shared_drives: ["query", ...PAGE], get_shared_drive_metadata: ["sharedDriveId"],
  },
  gcal: {
    list_events: ["calendarId", "startTime", "endTime", "eventType", "eventTypeFilter", "fullText", "orderBy", "timeZone", ...PAGE],
    search_events: ["query", ...PAGE],
    get_event: ["calendarId", "eventId"],
    list_calendars: PAGE,
    suggest_time: ["attendeeEmails", "durationMinutes", "startTime", "endTime", "timeZone"],
  },
};

/** The servers the gateway itself puts into a turn, and stands in front of: the apps of the catalogue and the panel. Any other that only borrows the name is somebody's own. */
export const OUR_SERVERS = new Set(["panel", "notion", "todoist", "calendly", "airtable", "clickup", "granola", "slack", "gdrive", "gcal"].map((id) => `ahiapp_${id}`));

const plain = (v) => v === null || ["string", "number", "boolean"].includes(typeof v);
/** Whether this tool of this app, given exactly this, is on the list. */
export function appReads(app, tool, input) {
  const tools = Object.hasOwn(APP_READS, app) ? APP_READS[app] : {}, fields = Object.hasOwn(tools, tool) ? tools[tool] : null;
  return !!fields && !!input && typeof input === "object" && !Array.isArray(input) && Object.entries(input).every(([k, v]) => fields.includes(k) && (plain(v) || (Array.isArray(v) && v.every(plain))));
}
