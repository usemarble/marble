import { createPolarSdkClient } from "@marble/auth/polar";
import { createRecordId } from "@marble/db/id";
import { member, usageEvent, workspace } from "@marble/db/schema";
import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import type { DbClient } from "@/lib/db";
import {
  checkApiUsage,
  notifyApiUsageAlert,
  type UsageCheckResult,
} from "@/lib/usage";
import type { ApiKeyApp } from "@/types/env";

interface AnalyticsTaskParams {
  db: DbClient;
  workspaceId: string;
  endpoint: string | null;
  method: string;
  status: number;
  polarAccessToken?: string;
  polarServer?: "production" | "sandbox";
  apiKeyType?: string;
}

export async function runAnalyticsTask({
  db,
  workspaceId,
  endpoint,
  method,
  status,
  polarAccessToken,
  polarServer,
  apiKeyType,
}: AnalyticsTaskParams): Promise<void> {
  try {
    await db.insert(usageEvent).values({
      id: createRecordId(),
      type: "api_request",
      workspaceId,
      endpoint,
    });

    let customerId = workspaceId;
    const foundWorkspace = await db.query.workspace.findFirst({
      where: eq(workspace.id, workspaceId),
      with: {
        members: {
          where: eq(member.role, "owner"),
          columns: {
            userId: true,
          },
        },
      },
    });

    if (foundWorkspace?.members[0]?.userId) {
      customerId = foundWorkspace.members[0].userId;
    }

    if (polarAccessToken) {
      const polar = createPolarSdkClient(
        polarAccessToken,
        polarServer ?? "sandbox"
      );
      try {
        await polar.events.ingest({
          events: [
            {
              name: "api_request",
              external_customer_id: customerId,
              metadata: {
                ...(endpoint && { endpoint }),
                method,
                status,
                ...(apiKeyType && { apiKeyType }),
              },
            },
          ],
        });
      } catch (polarError) {
        if (polarError instanceof Error) {
          console.error("[Analytics] Polar error:", polarError.message);
        }
      }
    } else {
      console.log(
        "[Analytics] Skipping Polar: POLAR_ACCESS_TOKEN not configured"
      );
    }
  } catch (err) {
    console.error("[Analytics] Error in analytics task:", err);
  }
}

/**
 * Emails the alert a request crossed, whatever its response. The usage
 * counter crosses each threshold once, so a failed request must not drop it.
 */
export function sendUsageAlert(
  c: Context,
  workspaceId: string,
  usageResult: UsageCheckResult | null
) {
  const { RESEND_API_KEY } = c.env;
  if (!(RESEND_API_KEY && usageResult?.alert)) {
    return;
  }
  c.executionCtx?.waitUntil(
    notifyApiUsageAlert(
      RESEND_API_KEY,
      c.get("db"),
      workspaceId,
      usageResult
    ).catch((error) => {
      console.error("[Analytics] Error sending usage threshold email:", error);
    })
  );
}

async function checkUsage(
  c: Context,
  workspaceId: string
): Promise<UsageCheckResult | null> {
  const { REDIS_URL, REDIS_TOKEN } = c.env;

  if (!workspaceId) {
    return null;
  }

  try {
    const db = c.get("db");
    const redis =
      REDIS_URL && REDIS_TOKEN
        ? { url: REDIS_URL, token: REDIS_TOKEN }
        : undefined;
    const result = await checkApiUsage(db, workspaceId, redis);

    if (!result.allowed) {
      return result;
    }

    return result;
  } catch (err) {
    console.error("[Analytics] Error checking usage limits:", err);
    return null;
  }
}

function isFeedbackPath(path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  const resource = segments[0] === "v1" ? segments[1] : segments[0];
  return resource === "feedback";
}

/**
 * Analytics middleware for API key authenticated routes.
 * Checks usage limits before the request and logs analytics after.
 */
export const analytics = (): MiddlewareHandler<ApiKeyApp> => {
  return async (c, next) => {
    // Feedback about Marble isn't content traffic: it neither counts toward
    // nor is blocked by the workspace's API request limit.
    if (isFeedbackPath(c.req.path)) {
      await next();
      return;
    }

    const method = c.req.method;
    const workspaceId = c.get("workspaceId");

    let usageResult: UsageCheckResult | null = null;

    if (workspaceId && method !== "OPTIONS") {
      usageResult = await checkUsage(c, workspaceId);

      if (usageResult && !usageResult.allowed) {
        return c.json(
          {
            error: "Usage limit exceeded",
            message:
              "You have reached your API request limit for this billing period. Please upgrade your plan or wait until your usage resets.",
          },
          429
        );
      }
    }

    await next();

    if (workspaceId) {
      sendUsageAlert(c, workspaceId, usageResult);
    }

    const { POLAR_ACCESS_TOKEN, POLAR_SERVER } = c.env;

    const apiKeyType = c.get("apiKeyType");
    const status = c.res.status ?? 200;

    if (!workspaceId || method === "OPTIONS" || status >= 400) {
      return;
    }

    const path = c.req.path;
    const pathParts = path.split("/").filter(Boolean);
    const endpoint = pathParts.length >= 1 ? `/${pathParts.join("/")}` : null;

    c.executionCtx?.waitUntil(
      runAnalyticsTask({
        db: c.get("db"),
        workspaceId,
        endpoint,
        method,
        status,
        polarAccessToken: POLAR_ACCESS_TOKEN,
        polarServer: POLAR_SERVER,
        apiKeyType,
      })
    );
  };
};
