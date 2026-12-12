import type { WorkspaceEventActorType } from "@marble/events";
import type { Context } from "hono";
import type { ApiKeyApp } from "@/types/env";

/**
 * Who a /v1 write is attributed to in workspace events and webhooks. An OAuth
 * write is recorded as MCP acting for the user who approved the connection;
 * the OAuth client and grant go on the request's log event. Neither carries a
 * token or secret.
 */
export function eventActor(c: Context<ApiKeyApp>): {
  actorType: WorkspaceEventActorType;
  actorId: string | undefined;
} {
  const oauth = c.get("oauth");
  if (oauth) {
    return { actorType: "mcp", actorId: oauth.userId };
  }
  return { actorType: "api_key", actorId: c.get("apiKeyId") };
}
