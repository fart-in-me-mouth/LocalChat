import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../../mcp/McpInvocationContext.ts";
import * as LocalChatSecrets from "../../LocalChatSecrets.ts";
import { localChatTool } from "../../mcp/toolkits/core/tools.ts";

const googleTool = {
  ...localChatTool,
  dependencies: [...localChatTool.dependencies, LocalChatSecrets.LocalChatSecrets],
};

export const GmailMessageSummarySchema = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  from: Schema.String,
  subject: Schema.String,
  date: Schema.String,
  snippet: Schema.String,
});

export const DriveFileSummarySchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  modifiedTime: Schema.String,
  webViewLink: Schema.String,
});

export const CalendarEventSummarySchema = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  start: Schema.String,
  end: Schema.String,
  location: Schema.String,
  attendeesCount: Schema.Int,
  htmlLink: Schema.String,
});

const GmailSearchTool = Tool.make("lc_gmail_search", {
  ...googleTool,
  description:
    "Search the user's Gmail messages using standard Gmail query syntax (e.g. from:, subject:, is:unread, newer_than:7d). Returns compact metadata.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    maxResults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
  }),
  success: Schema.Struct({
    messages: Schema.Array(GmailMessageSummarySchema),
    resultCount: Schema.Int,
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GmailReadTool = Tool.make("lc_gmail_read", {
  ...googleTool,
  description:
    "Read a specific Gmail message by ID. Decodes plain text (or strips HTML) and truncates cleanly within the tool output limit.",
  parameters: Schema.Struct({
    messageId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    maxChars: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 6500 })),
    ),
  }),
  success: Schema.Struct({
    id: Schema.String,
    threadId: Schema.String,
    from: Schema.String,
    to: Schema.String,
    cc: Schema.optionalKey(Schema.String),
    subject: Schema.String,
    date: Schema.String,
    body: Schema.String,
    totalChars: Schema.Int,
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DriveSearchTool = Tool.make("lc_drive_search", {
  ...googleTool,
  description:
    "Search files in the user's Google Drive by name or content, optionally filtered by MIME type.",
  parameters: Schema.Struct({
    query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    mimeType: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    ),
    maxResults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))),
  }),
  success: Schema.Struct({
    files: Schema.Array(DriveFileSummarySchema),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DriveListTool = Tool.make("lc_drive_list", {
  ...googleTool,
  description:
    "List recent files in the user's Google Drive, or list files inside a specific folderId.",
  parameters: Schema.Struct({
    folderId: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    ),
    maxResults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }))),
  }),
  success: Schema.Struct({
    files: Schema.Array(DriveFileSummarySchema),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DriveReadTool = Tool.make("lc_drive_read", {
  ...googleTool,
  description:
    "Read text content from a Google Doc, Google Sheet (as CSV), Google Slides deck, or plain text/JSON file in Google Drive. Paginate long documents with offset and nextOffset.",
  parameters: Schema.Struct({
    fileId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    maxChars: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 6500 })),
    ),
  }),
  success: Schema.Struct({
    fileId: Schema.String,
    name: Schema.String,
    mimeType: Schema.String,
    content: Schema.String,
    totalChars: Schema.Int,
    nextOffset: Schema.NullOr(Schema.Int),
    webViewLink: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CalendarListEventsTool = Tool.make("lc_calendar_list_events", {
  ...googleTool,
  description:
    "List events from the user's primary Google Calendar. Optionally filter by ISO-8601 timeMin, timeMax, or search query.",
  parameters: Schema.Struct({
    timeMin: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
    timeMax: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
    query: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300))),
    maxResults: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
  }),
  success: Schema.Struct({
    events: Schema.Array(CalendarEventSummarySchema),
    truncated: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GmailDraftTool = Tool.make("lc_gmail_draft", {
  ...googleTool,
  description:
    "Create a Gmail draft after asking the user for confirmation. Never creates a draft if the user declines.",
  parameters: Schema.Struct({
    to: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    subject: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    body: Schema.String.check(Schema.isMaxLength(20_000)),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["created", "declined", "expired"]),
    draftId: Schema.optionalKey(Schema.String),
    messageId: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GmailSendTool = Tool.make("lc_gmail_send", {
  ...googleTool,
  description:
    "Send an email via Gmail after showing the exact recipients, subject, and full body to the user for confirmation. Never sends if the user declines.",
  parameters: Schema.Struct({
    to: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    subject: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    body: Schema.String.check(Schema.isMaxLength(20_000)),
    cc: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
    bcc: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["sent", "declined", "expired"]),
    messageId: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DriveCreateDocTool = Tool.make("lc_drive_create_doc", {
  ...googleTool,
  description:
    "Create a new Google Doc in the user's Google Drive after asking the user for confirmation.",
  parameters: Schema.Struct({
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
    content: Schema.String.check(Schema.isMaxLength(100_000)),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["created", "declined", "expired"]),
    fileId: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    webViewLink: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CalendarCreateEventTool = Tool.make("lc_calendar_create_event", {
  ...googleTool,
  description:
    "Create an event on the user's primary Google Calendar after asking the user for confirmation.",
  parameters: Schema.Struct({
    summary: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
    startIso: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    endIso: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(5000))),
    location: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
    attendees: Schema.optionalKey(
      Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(320))).check(
        Schema.isMaxLength(50),
      ),
    ),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["created", "declined", "expired"]),
    eventId: Schema.optionalKey(Schema.String),
    htmlLink: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CalendarUpdateEventTool = Tool.make("lc_calendar_update_event", {
  ...googleTool,
  description:
    "Update fields on an existing Google Calendar event after showing the proposed changes to the user for confirmation.",
  parameters: Schema.Struct({
    eventId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    summary: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
    ),
    startIso: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
    ),
    endIso: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
    description: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(5000))),
    location: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["updated", "declined", "expired"]),
    eventId: Schema.optionalKey(Schema.String),
    htmlLink: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const CalendarDeleteEventTool = Tool.make("lc_calendar_delete_event", {
  ...googleTool,
  description:
    "Delete an event from the user's primary Google Calendar after asking the user for confirmation.",
  parameters: Schema.Struct({
    eventId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    summary: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["deleted", "declined", "expired"]),
    eventId: Schema.String,
    message: Schema.String,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const GoogleToolkit = Toolkit.make(
  GmailSearchTool,
  GmailReadTool,
  DriveSearchTool,
  DriveListTool,
  DriveReadTool,
  CalendarListEventsTool,
  GmailDraftTool,
  GmailSendTool,
  DriveCreateDocTool,
  CalendarCreateEventTool,
  CalendarUpdateEventTool,
  CalendarDeleteEventTool,
);
