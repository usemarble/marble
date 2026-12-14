import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createRecordId } from "@marble/db/id";
import {
  FEEDBACK_IMPACTS,
  FEEDBACK_KINDS,
  feedback as feedbackTable,
} from "@marble/db/schema";
import { and, count, eq, gte, sql } from "drizzle-orm";
import { requireWorkspaceId } from "@/lib/workspace";
import {
  ErrorSchema,
  ForbiddenSchema,
  ServerErrorSchema,
} from "@/schemas/common";
import type { ApiKeyApp } from "@/types/env";

/** Reports a workspace may send per rolling hour. */
export const FEEDBACK_HOURLY_LIMIT = 20;
const HOUR_MS = 60 * 60 * 1000;

const optionalText = (max: number, description: string) =>
  z.string().trim().min(1).max(max).optional().openapi({ description });

export const SubmitFeedbackBodySchema = z
  .object({
    message: z.string().trim().min(10).max(4000).openapi({
      description:
        "What went wrong or could be better: the goal, what was tried and what happened.",
      example:
        "create_post returned 400 for a scheduled post with publishedAt 2027-01-05T09:00:00. The error didn't say which field was wrong.",
    }),
    kind: z.enum(FEEDBACK_KINDS).openapi({
      description:
        "bug: something broke. missing: a capability Marble lacks. confusing: docs, errors or behavior were unclear. idea: a suggestion.",
    }),
    impact: z.enum(FEEDBACK_IMPACTS).optional().openapi({
      description:
        "blocked: the task couldn't be finished. worked_around: it was finished another way. friction: it worked but was harder than it should be.",
    }),
    task: optionalText(500, "The user's goal, in a short phrase."),
    toolName: optionalText(100, "The MCP tool or API route involved."),
    error: optionalText(2000, "The error text Marble returned, if any."),
    clientName: optionalText(100, "The agent or MCP client's name."),
    clientVersion: optionalText(50, "The agent or MCP client's version."),
    serverVersion: optionalText(50, "The Marble MCP server's version."),
    source: z.enum(["mcp", "api"]).optional().openapi({
      description:
        "mcp when sent by Marble's MCP server, api otherwise. Defaults to api.",
    }),
  })
  .openapi("SubmitFeedbackBody");

const SubmitFeedbackResponseSchema = z
  .object({
    id: z.string().openapi({ example: "cryitfjp5678mn09qrstuvwx" }),
    received: z.literal(true),
  })
  .openapi("SubmitFeedbackResponse");

const RateLimitedSchema = z
  .object({
    error: z.string().openapi({ example: "Too many feedback reports" }),
    message: z.string(),
  })
  .openapi("FeedbackRateLimited");

const submitFeedbackRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Feedback"],
  summary: "Send feedback",
  description:
    "Report a bug, a missing capability or something confusing about Marble. Meant for agents working through the MCP server. Requires a private API key or an MCP sign-in. Leave out secrets and personal data.",
  request: {
    body: {
      content: { "application/json": { schema: SubmitFeedbackBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      content: {
        "application/json": { schema: SubmitFeedbackResponseSchema },
      },
      description: "Feedback received",
    },
    400: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Invalid request body",
    },
    403: {
      content: { "application/json": { schema: ForbiddenSchema } },
      description: "Public API key used",
    },
    429: {
      content: { "application/json": { schema: RateLimitedSchema } },
      description: "Hourly feedback limit reached for this workspace",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

// Marble API keys and JWT-shaped tokens are removed before anything is stored,
// since agents don't always follow the instruction to leave them out.
const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /\bm[sp]k_[A-Za-z0-9_-]+/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
];

export function redactSecrets(value: string): string {
  return SECRET_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, "[redacted]"),
    value
  );
}

const redactOptional = (value: string | undefined) =>
  value === undefined ? null : redactSecrets(value);

function truncate(value: string, max: number) {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

const KIND_COLORS: Record<string, number> = {
  bug: 0xe5_48_4d,
  confusing: 0xf5_a5_24,
  missing: 0x3b_82_f6,
  idea: 0x22_c5_5e,
};

const KIND_LABELS: Record<string, string> = {
  bug: "Bug",
  confusing: "Confusing",
  missing: "Missing",
  idea: "Idea",
};

export interface FeedbackNotification {
  id: string;
  workspaceId: string;
  userId: string | null;
  source: string;
  kind: string;
  impact: string | null;
  message: string;
  task: string | null;
  toolName: string | null;
  error: string | null;
  clientName: string | null;
  clientVersion: string | null;
  serverVersion: string | null;
}

/** A triple backtick in agent text would end the code block early. */
const escapeCodeBlock = (value: string) =>
  value.replaceAll("```", "`\u200b``");

interface EmbedField {
  name: string;
  value: string;
  inline: boolean;
}

/**
 * Builds the Discord webhook body: one embed per report, coloured by kind,
 * with every stored field. Discord caps an embed's description at 4096
 * characters and a field's value at 1024.
 */
export function buildDiscordPayload(
  report: FeedbackNotification,
  receivedAt: Date
) {
  const client = [report.clientName, report.clientVersion]
    .filter(Boolean)
    .join(" ");
  const fields: EmbedField[] = [];
  const add = (name: string, value: string | null, inline = false) => {
    if (value) {
      fields.push({ name, value: truncate(value, 1024), inline });
    }
  };

  add("Task", report.task);
  add("Tool", report.toolName && `\`${report.toolName}\``, true);
  add("Impact", report.impact, true);
  add("Source", report.source, true);
  add("Client", client, true);
  add("Server", report.serverVersion, true);
  add("User", report.userId, true);
  add(
    "Error",
    report.error &&
      `\`\`\`\n${truncate(escapeCodeBlock(report.error), 1000)}\n\`\`\``
  );

  const who = report.source === "app" ? "User" : "Agent";
  return {
    embeds: [
      {
        title: `${who} feedback: ${KIND_LABELS[report.kind] ?? report.kind}`,
        description: truncate(report.message, 4096),
        color: KIND_COLORS[report.kind] ?? 0x88_88_88,
        fields,
        footer: { text: `${report.id} · workspace ${report.workspaceId}` },
        timestamp: receivedAt.toISOString(),
      },
    ],
    // Report text is agent-written: never let it ping anyone.
    allowed_mentions: { parse: [] },
  };
}

async function notifyDiscord(
  webhookUrl: string,
  report: FeedbackNotification
) {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildDiscordPayload(report, new Date())),
    });
    if (!response.ok) {
      console.error("[Feedback] Discord notification failed:", response.status);
    }
  } catch (error) {
    console.error("[Feedback] Discord notification failed:", error);
  }
}

const feedback = new OpenAPIHono<ApiKeyApp>();

feedback.openapi(submitFeedbackRoute, async (c) => {
  // Public keys ship in front-end code, so anyone could send feedback with one.
  if (c.get("apiKeyType") !== "private") {
    return c.json(
      {
        error: "Forbidden",
        message:
          "Sending feedback requires a private API key (msk_...) or an MCP sign-in.",
      },
      403 as const
    );
  }

  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const body = c.req.valid("json");

    const report = {
      id: createRecordId(),
      workspaceId,
      userId: c.get("oauth")?.userId ?? null,
      source: body.source ?? "api",
      kind: body.kind,
      impact: body.impact ?? null,
      message: redactSecrets(body.message),
      task: redactOptional(body.task),
      toolName: redactOptional(body.toolName),
      error: redactOptional(body.error),
      clientName: redactOptional(body.clientName),
      clientVersion: redactOptional(body.clientVersion),
      serverVersion: redactOptional(body.serverVersion),
    };

    // The lock makes count-then-insert atomic per workspace, so concurrent
    // requests can't each see room under the limit.
    const accepted = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`feedback:${workspaceId}`}, 0))`
      );
      const [recent] = await tx
        .select({ value: count() })
        .from(feedbackTable)
        .where(
          and(
            eq(feedbackTable.workspaceId, workspaceId),
            gte(feedbackTable.createdAt, new Date(Date.now() - HOUR_MS))
          )
        );
      if ((recent?.value ?? 0) >= FEEDBACK_HOURLY_LIMIT) {
        return false;
      }
      await tx.insert(feedbackTable).values(report);
      return true;
    });

    if (!accepted) {
      return c.json(
        {
          error: "Too many feedback reports",
          message: `This workspace has sent ${FEEDBACK_HOURLY_LIMIT} reports in the last hour. Combine related observations into one report and try again later.`,
        },
        429 as const
      );
    }

    const webhookUrl = c.env.FEEDBACK_DISCORD_WEBHOOK_URL;
    if (webhookUrl) {
      c.executionCtx.waitUntil(notifyDiscord(webhookUrl, report));
    }

    return c.json({ id: report.id, received: true as const }, 201 as const);
  } catch (error) {
    console.error("[Feedback] Failed to store feedback:", error);
    return c.json(
      {
        error: "Internal server error",
        message: "Failed to store feedback",
      },
      500 as const
    );
  }
});

export default feedback;
