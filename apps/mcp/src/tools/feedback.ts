import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { writeJsonApi } from "@/lib/api";
import { MCP_SERVER_VERSION } from "@/lib/constants";
import { toolResult } from "@/lib/mcp";
import { createAnnotations } from "./shared";

const optionalText = (max: number, description: string) =>
  z.string().trim().min(1).max(max).optional().describe(description);

export function registerFeedbackTools(
  server: McpServer,
  apiBaseUrl: string,
  apiKey: string
) {
  server.registerTool(
    "submit_feedback",
    {
      title: "Submit Feedback",
      annotations: { ...createAnnotations, title: "Submit Feedback" },
      description:
        "Send feedback about Marble itself to the Marble team: a bug, a missing capability, or a confusing tool, error or doc you hit while working for the user. Not for the user's own content. Only send it when the user has agreed to share it. Leave out secrets, API keys, personal data and post content; describe the problem instead. Combine related observations into one report.",
      inputSchema: {
        message: z
          .string()
          .trim()
          .min(10)
          .max(4000)
          .describe(
            "What happened: the user's goal, what you tried, what Marble returned, and what you expected instead."
          ),
        kind: z
          .enum(["bug", "missing", "confusing", "idea"])
          .describe(
            "bug: something broke. missing: a capability Marble lacks. confusing: a tool, error or doc was unclear. idea: a suggestion."
          ),
        impact: z
          .enum(["blocked", "worked_around", "friction"])
          .optional()
          .describe(
            "blocked: the task couldn't be finished. worked_around: you finished it another way. friction: it worked but was harder than it should be."
          ),
        task: optionalText(500, "The user's goal, in a short phrase."),
        toolName: optionalText(100, "The Marble tool involved, if any."),
        error: optionalText(
          2000,
          "The error text Marble returned, if any, without credentials."
        ),
        clientName: optionalText(
          100,
          "Your client or agent's name, such as Claude Code or Cursor."
        ),
      },
    },
    async ({ message, kind, impact, task, toolName, error, clientName }) => {
      // Stateless requests may not carry the client's initialize info, so the
      // agent's own clientName is the fallback.
      const client = server.server.getClientVersion();
      return toolResult(
        await writeJsonApi(apiBaseUrl, apiKey, "POST", "/v1/feedback", {
          message,
          kind,
          impact,
          task,
          toolName,
          error,
          clientName: client?.name ?? clientName,
          clientVersion: client?.version,
          serverVersion: MCP_SERVER_VERSION,
          source: "mcp",
        })
      );
    }
  );
}
