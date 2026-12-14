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

/**
 * Where a report came from: an agent through the MCP server or API, the docs,
 * or a person in the dashboard (`app`).
 */
export const FEEDBACK_SOURCES = ["mcp", "api", "docs", "app"] as const;
export const FEEDBACK_KINDS = [
  "bug",
  "missing",
  "confusing",
  "idea",
] as const;
export const FEEDBACK_IMPACTS = [
  "blocked",
  "worked_around",
  "friction",
] as const;
export const FEEDBACK_STATUSES = [
  "new",
  "triaged",
  "done",
  "ignored",
] as const;

export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export type FeedbackImpact = (typeof FEEDBACK_IMPACTS)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/**
 * Reports about Marble itself: bugs, missing features and confusing behavior,
 * from agents working for a user or from people in the dashboard. Every text
 * column is untrusted input, so escape it wherever it is displayed.
 */
export const feedback = pgTable(
  "feedback",
  {
    id: text("id").primaryKey().$defaultFn(createId).notNull(),
    workspaceId: text("workspaceId").notNull(),
    /** Set for OAuth connections and the dashboard; API keys carry no user. */
    userId: text("userId"),
    source: text("source").$type<FeedbackSource>().notNull(),
    kind: text("kind").$type<FeedbackKind>().notNull(),
    impact: text("impact").$type<FeedbackImpact>(),
    message: text("message").notNull(),
    task: text("task"),
    toolName: text("toolName"),
    error: text("error"),
    clientName: text("clientName"),
    clientVersion: text("clientVersion"),
    serverVersion: text("serverVersion"),
    status: text("status")
      .$type<FeedbackStatus>()
      .default("new")
      .notNull(),
    resolvedAt: timestamp("resolvedAt", { precision: 3, mode: "date" }),
    createdAt: timestamp("createdAt", { precision: 3, mode: "date" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  (table) => [
    index("feedback_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt
    ),
    index("feedback_status_createdAt_idx").on(
      table.status,
      table.createdAt
    ),
    foreignKey({
      columns: [table.workspaceId],
      foreignColumns: [workspace.id],
      name: "feedback_workspaceId_fkey",
    })
      .onUpdate("cascade")
      .onDelete("cascade"),
    foreignKey({
      columns: [table.userId],
      foreignColumns: [user.id],
      name: "feedback_userId_fkey",
    })
      .onUpdate("cascade")
      .onDelete("set null"),
  ]
);
