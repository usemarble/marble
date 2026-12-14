import { createId } from "@paralleldrive/cuid2";
import {
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { workspace } from "./workspaces";

/** Where a report came from. Only the MCP tool sends feedback today. */
export const AGENT_FEEDBACK_SOURCES = ["mcp", "api", "docs"] as const;
export const AGENT_FEEDBACK_KINDS = [
  "bug",
  "missing",
  "confusing",
  "idea",
] as const;
export const AGENT_FEEDBACK_IMPACTS = [
  "blocked",
  "worked_around",
  "friction",
] as const;
export const AGENT_FEEDBACK_STATUSES = [
  "new",
  "triaged",
  "done",
  "ignored",
] as const;

export type AgentFeedbackSource = (typeof AGENT_FEEDBACK_SOURCES)[number];
export type AgentFeedbackKind = (typeof AGENT_FEEDBACK_KINDS)[number];
export type AgentFeedbackImpact = (typeof AGENT_FEEDBACK_IMPACTS)[number];
export type AgentFeedbackStatus = (typeof AGENT_FEEDBACK_STATUSES)[number];

/**
 * Reports agents send about Marble itself: bugs, missing features and
 * confusing behavior they hit while working for a user. Every column written
 * by the agent is untrusted text, so escape it wherever it is displayed.
 */
export const agentFeedback = pgTable(
  "agent_feedback",
  {
    id: text("id").primaryKey().$defaultFn(createId).notNull(),
    workspaceId: text("workspaceId").notNull(),
    /** Set for OAuth connections; API keys carry no user. */
    userId: text("userId"),
    source: text("source").$type<AgentFeedbackSource>().notNull(),
    kind: text("kind").$type<AgentFeedbackKind>().notNull(),
    impact: text("impact").$type<AgentFeedbackImpact>(),
    message: text("message").notNull(),
    task: text("task"),
    toolName: text("toolName"),
    error: text("error"),
    clientName: text("clientName"),
    clientVersion: text("clientVersion"),
    serverVersion: text("serverVersion"),
    status: text("status")
      .$type<AgentFeedbackStatus>()
      .default("new")
      .notNull(),
    resolvedAt: timestamp("resolvedAt", { precision: 3, mode: "date" }),
    createdAt: timestamp("createdAt", { precision: 3, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => [
    index("agent_feedback_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt
    ),
    index("agent_feedback_status_createdAt_idx").on(
      table.status,
      table.createdAt
    ),
    foreignKey({
      columns: [table.workspaceId],
      foreignColumns: [workspace.id],
      name: "agent_feedback_workspaceId_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [user.id],
      name: "agent_feedback_userId_fkey",
    })
      .onUpdate("cascade")
      .onDelete("set null"),
  ]
);
