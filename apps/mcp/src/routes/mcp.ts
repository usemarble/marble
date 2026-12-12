import { createMcpHandler } from "agents/mcp";
import { Hono } from "hono";
import { getCredential } from "@/lib/auth";
import { MCP_HANDLER_CORS } from "@/lib/cors";
import {
  isOAuthAccessToken,
  temporarilyUnavailableResponse,
  unauthorizedResponse,
  verifyAccessToken,
} from "@/lib/oauth";
import { createServer } from "@/server";
import type { Env } from "@/types";

export const mcpRoute = new Hono<{ Bindings: Env }>();

mcpRoute.all("/", async (c) => {
  const credential = getCredential(c.req.raw);
  if (!credential) {
    // The challenge is what lets an MCP client discover Marble's OAuth server
    // and start the sign-in. API-key clients just see a 401 as before.
    return unauthorizedResponse(c.env, {
      message:
        "Sign in to Marble, or send a Marble API key in the Authorization header.",
    });
  }

  if (isOAuthAccessToken(credential)) {
    const result = await verifyAccessToken(c.env, credential);
    if (result === "unavailable") {
      // Marble's signing keys couldn't be fetched. The token may be fine, so
      // ask the client to retry rather than sending it back through sign-in.
      return temporarilyUnavailableResponse();
    }
    if (!result) {
      return unauthorizedResponse(c.env, {
        invalidToken: true,
        message: "The Marble access token is invalid or expired.",
      });
    }
  }

  // Both credentials go to the Marble API as a bearer token. The API checks
  // an OAuth token's grant, workspace membership and scopes on every call.
  const server = createServer(c.env.MARBLE_API_URL, credential);
  const handler = createMcpHandler(server, {
    route: "/mcp",
    corsOptions: MCP_HANDLER_CORS,
  });

  // Hono exposes a cross-platform subset of this Worker's execution context.
  return handler(c.req.raw, c.env, c.executionCtx as ExecutionContext);
});
