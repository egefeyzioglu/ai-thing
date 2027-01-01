import { AgentFeedbackKind, AgentFeedbackTrace } from "@t3tools/contracts/agentFeedback";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "AI Thing tool name, `ai-thing` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `t3_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in AI Thing under Settings > Maintenance, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `ai-thing feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `ai-thing feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "ai-thing feedback cli";

/** Listed `ai-thing` command paths a report may name. */
const T3_CLI_COMMANDS: ReadonlyArray<string> = [
  "ai-thing",
  "ai-thing help",
  "ai-thing serve",
  "ai-thing app",
  "ai-thing pair",
  "ai-thing auth",
  "ai-thing auth connect-device",
  "ai-thing auth connect-device approve",
  "ai-thing auth connect-device list",
  "ai-thing auth connect-device revoke",
  "ai-thing auth pairing",
  "ai-thing auth pairing create",
  "ai-thing auth pairing list",
  "ai-thing auth pairing revoke",
  "ai-thing auth session",
  "ai-thing auth session issue",
  "ai-thing auth session list",
  "ai-thing auth session revoke",
  "ai-thing environment",
  "ai-thing environment name",
  "ai-thing environment link",
  "ai-thing environment list",
  "ai-thing environment unlink",
  "ai-thing mcp",
  "ai-thing mcp url",
  "ai-thing browser",
  "ai-thing browser open",
  "ai-thing browser setup",
  "ai-thing project",
  "ai-thing project add",
  "ai-thing project remove",
  "ai-thing project rename",
  "ai-thing thread",
  "ai-thing thread list",
  "ai-thing thread start",
  "ai-thing thread send",
  "ai-thing thread show",
  "ai-thing thread configure",
  "ai-thing thread settle",
  "ai-thing thread unsettle",
  "ai-thing usage",
  "ai-thing usage limits",
  "ai-thing usage tokens",
  "ai-thing usage cost",
  "ai-thing feedback",
  "ai-thing feedback list",
  "ai-thing workflow",
  "ai-thing workflow start",
  "ai-thing workflow list",
  "ai-thing workflow show",
  "ai-thing workflow resume",
  "ai-thing workflow cancel",
  "ai-thing workflow signal",
  "ai-thing workflow withdraw",
  "ai-thing workflow questions",
  "ai-thing workflow hooks",
  "ai-thing workflow store",
  "ai-thing workflow store list",
  "ai-thing workflow store set",
  "ai-thing workflow store delete",
  "ai-thing up",
  "ai-thing status",
  "ai-thing service",
  "ai-thing service install",
  "ai-thing service restart",
  "ai-thing service uninstall",
  "ai-thing service status",
  "ai-thing service protect",
  "ai-thing update",
  "ai-thing install",
  "ai-thing uninstall",
  "ai-thing theme",
  "ai-thing theme set",
  "ai-thing theme clear",
  "ai-thing theme show",
  "ai-thing trace",
  "ai-thing trace summary",
  "ai-thing doctor",
  "ai-thing policy",
  "ai-thing policy show",
  "ai-thing policy check",
  "ai-thing policy templates",
  "ai-thing policy settings",
  "ai-thing policy sign",
  "ai-thing connect",
  "ai-thing connect link",
  "ai-thing connect login",
  "ai-thing connect logout",
  "ai-thing connect publish",
  "ai-thing connect request",
  "ai-thing connect request status",
  "ai-thing connect request cancel",
  "ai-thing connect status",
  "ai-thing connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `t3-code-direct` for AI Thing tools it keeps out of Code Mode.
const T3_PREFIX = /^(?:mcp[-_]{1,2})?t3[-_]?code(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered AI Thing tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveT3McpToolId(name) ?? name.replace(T3_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `t3-code-<thread>_`, underscores and all: the longest name wins.
  if (!/^t3-code-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: an AI Thing tool, an `ai-thing` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (T3_CLI_COMMANDS.includes(subject)) return subject;
  return resolveT3ToolName(subject, toolNames) ?? "general";
};
