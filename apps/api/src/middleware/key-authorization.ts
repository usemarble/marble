import {
  CONTENT_READ_SCOPE,
  CONTENT_WRITE_SCOPE,
  looksLikeJwt,
  verifyOAuthAccessToken,
} from "@marble/auth/oauth";
import { apiKey } from "@marble/db/schema";
import {
  API_KEY_DRAFT_READ_SCOPES,
  API_KEY_READ_SCOPES,
  API_KEY_WRITE_SCOPES,
  type ApiScope,
} from "@marble/utils/api-key-scopes";
import { Redis } from "@upstash/redis";
import { eq, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { hashApiKey } from "@/lib/crypto";
import type { ApiKeyApp } from "@/types/env";

/**
 * The /v1 scopes an OAuth grant maps to. `content:read` covers drafts, which a
 * public API key can't read. `content:write` includes reads too: every write
 * tool reads first, and changing content already reveals it.
 */
export function apiScopesForOAuth(scopes: readonly string[]): ApiScope[] {
  const granted = new Set<ApiScope>();
  if (
    scopes.includes(CONTENT_READ_SCOPE) ||
    scopes.includes(CONTENT_WRITE_SCOPE)
  ) {
    for (const scope of [
      ...API_KEY_READ_SCOPES,
      ...API_KEY_DRAFT_READ_SCOPES,
    ]) {
      granted.add(scope);
    }
  }
  if (scopes.includes(CONTENT_WRITE_SCOPE)) {
    for (const scope of API_KEY_WRITE_SCOPES) {
      granted.add(scope);
    }
  }
  return [...granted];
}

/**
 * Authorizes an MCP client's OAuth access token. The token is accepted only on
 * these /v1 content routes: the dashboard's /rpc and every non-content surface
 * read a browser session and never look at a bearer token, so OAuth fails
 * closed everywhere else.
 */
async function authorizeOAuthToken(c: Context<ApiKeyApp>, token: string) {
  const result = await verifyOAuthAccessToken({
    db: c.get("db"),
    redis: new Redis({ url: c.env.REDIS_URL, token: c.env.REDIS_TOKEN }),
    token,
    issuer: `${c.env.BETTER_AUTH_URL}/api/auth`,
    audience: c.env.MCP_RESOURCE_URL,
  });

  if (!result.ok) {
    c.header(
      "WWW-Authenticate",
      `Bearer error="${result.error}", error_description="${result.description}"`
    );
    return c.json({ error: "Unauthorized", message: result.description }, 401);
  }

  const { actor } = result;
  c.set("workspaceId", actor.workspaceId);
  c.set("oauth", actor);
  // Writes and draft reads are gated by scope, as for a private key.
  c.set("apiKeyType", "private");
  c.set("apiKeyScopes", apiScopesForOAuth(actor.scopes));
  c.get("log")?.set({
    workspaceId: actor.workspaceId,
    auth: "oauth",
    oauth: {
      userId: actor.userId,
      clientId: actor.clientId,
      grantId: actor.grantId,
      scopes: actor.scopes,
    },
  });
  return null;
}

/**
 * API Key Authorization Middleware
 * Verifies API keys from Authorization header or ?key= query parameter, and
 * OAuth access tokens issued to MCP clients from the Authorization header.
 * Sets workspaceId and apiKeyId (or the OAuth actor) for downstream use
 */
export const keyAuthorization =
  (): MiddlewareHandler<ApiKeyApp> => async (c, next) => {
    const db = c.get("db");

    let apiKeyValue: string | null = null;

    const authHeader = c.req.header("Authorization");
    if (authHeader) {
      if (authHeader.startsWith("Bearer ")) {
        apiKeyValue = authHeader.slice(7);
      } else {
        apiKeyValue = authHeader;
      }
    }

    if (!apiKeyValue) {
      apiKeyValue = c.req.query("key") ?? null;
    }

    if (!apiKeyValue) {
      return c.json(
        {
          error: "Unauthorized",
          message:
            "API key required. Provide via Authorization header or ?key= query parameter",
        },
        401
      );
    }

    if (looksLikeJwt(apiKeyValue)) {
      if (!authHeader) {
        // Access tokens never travel in a URL, where logs and caches keep them.
        return c.json(
          {
            error: "Unauthorized",
            message: "Send the access token in the Authorization header.",
          },
          401
        );
      }
      try {
        const rejected = await authorizeOAuthToken(c, apiKeyValue);
        if (rejected) {
          return rejected;
        }
      } catch (error) {
        console.error("[KeyAuth] Error verifying OAuth token:", error);
        return c.json({ error: "Failed to verify access token" }, 500);
      }
      await next();
      return;
    }

    try {
      const hashedKey = await hashApiKey(apiKeyValue);

      const key = await db.query.apiKey.findFirst({
        where: eq(apiKey.key, hashedKey),
        columns: {
          id: true,
          workspaceId: true,
          type: true,
          scopes: true,
          enabled: true,
          expiresAt: true,
        },
      });

      if (!key) {
        return c.json(
          {
            error: "Unauthorized",
            message: "Invalid API key",
          },
          401
        );
      }

      if (!key.enabled) {
        return c.json(
          {
            error: "Unauthorized",
            message: "API key is disabled",
          },
          401
        );
      }

      if (key.expiresAt && key.expiresAt < new Date()) {
        return c.json(
          {
            error: "Unauthorized",
            message: "API key has expired",
          },
          401
        );
      }

      c.executionCtx?.waitUntil(
        (async () => {
          await db
            .update(apiKey)
            .set({
              lastUsed: new Date(),
              requestCount: sql`${apiKey.requestCount} + 1`,
            })
            .where(eq(apiKey.id, key.id));
        })()
      );

      c.set("workspaceId", key.workspaceId);
      c.set("apiKeyId", key.id);
      c.set("apiKeyType", key.type);
      c.set("apiKeyScopes", key.scopes);
      c.get("log")?.set({
        workspaceId: key.workspaceId,
        apiKeyId: key.id,
        apiKeyType: key.type,
      });

      if (c.req.method !== "GET" && key.type !== "private") {
        return c.json(
          {
            error: "Forbidden",
            message:
              "Write operations require a private API key (msk_...). Public keys are read-only.",
          },
          403
        );
      }

      await next();
    } catch (error) {
      console.error("[KeyAuth] Error verifying API key:", error);
      return c.json({ error: "Failed to verify API key" }, 500);
    }
  };
