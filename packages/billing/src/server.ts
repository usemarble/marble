import type { DbClient } from "@marble/db";
import { subscription, workspace } from "@marble/db/schema";
import type { Redis } from "@upstash/redis";
import { desc, eq, inArray } from "drizzle-orm";
import {
  getBillingPeriod,
  resolveLimits,
  type WorkspaceLimits,
} from "./limits";
import { getWorkspacePlan } from "./plans";

/**
 * The plan, limits and usage window a workspace has right now, read fresh from
 * the database. Write paths that enforce a limit use this; request paths use
 * the cached `findWorkspaceLimits`.
 */
export async function loadWorkspaceLimits(
  db: DbClient,
  workspaceId: string,
  now: Date = new Date()
): Promise<WorkspaceLimits> {
  const found = await db.query.workspace.findFirst({
    where: eq(workspace.id, workspaceId),
    columns: { createdAt: true },
    with: {
      subscriptions: {
        where: inArray(subscription.status, ["active", "trialing", "canceled"]),
        orderBy: desc(subscription.createdAt),
        limit: 1,
        columns: {
          plan: true,
          status: true,
          cancelAtPeriodEnd: true,
          currentPeriodStart: true,
          currentPeriodEnd: true,
        },
      },
      limitOverride: true,
    },
  });

  const latest = found?.subscriptions[0] ?? null;
  const plan = getWorkspacePlan(latest, now);
  return {
    plan,
    limits: resolveLimits(plan, found?.limitOverride, now),
    period: getBillingPeriod(latest, found?.createdAt ?? null, now),
  };
}

type LimitsCache = Pick<Redis, "get" | "set" | "del">;

const limitsKey = (workspaceId: string) => `limits:${workspaceId}`;

/**
 * Plan changes and override edits clear the key, so the TTL only bounds how
 * long a missed clear (or a hand-edited override row) takes to apply.
 */
const TTL_SECONDS = 60;

/**
 * Never cache a period past its end: the API re-seeds its usage counter from
 * the cached period when the counter expires at the period boundary, and a
 * stale period would count last month's requests against the new one. A
 * period that has already ended (a renewal webhook running late) is held for
 * a second, so it is reread at most that often.
 */
function ttlFor({ period }: WorkspaceLimits, now: Date) {
  const untilPeriodEnd = Math.floor(
    (period.end.getTime() - now.getTime()) / 1000
  );
  return Math.max(1, Math.min(TTL_SECONDS, untilPeriodEnd));
}

/** Redis stores the period's dates as ISO strings. */
type CachedLimits = Omit<WorkspaceLimits, "period"> & {
  period: { start: string; end: string };
};

/**
 * `loadWorkspaceLimits` behind a short Redis cache. Redis only speeds this up:
 * an outage falls back to the database instead of failing the request.
 */
export async function findWorkspaceLimits(
  { db, redis }: { db: DbClient; redis: LimitsCache },
  workspaceId: string
): Promise<WorkspaceLimits> {
  const key = limitsKey(workspaceId);
  try {
    const cached = await redis.get<CachedLimits>(key);
    if (cached) {
      return {
        ...cached,
        period: {
          start: new Date(cached.period.start),
          end: new Date(cached.period.end),
        },
      };
    }
  } catch (error) {
    console.error(`[Billing] GET failed for ${key}:`, error);
  }

  const now = new Date();
  const limits = await loadWorkspaceLimits(db, workspaceId, now);
  try {
    await redis.set(key, limits, { ex: ttlFor(limits, now) });
  } catch (error) {
    console.error(`[Billing] SET failed for ${key}:`, error);
  }
  return limits;
}

export async function clearWorkspaceLimits(
  redis: LimitsCache,
  workspaceId: string
) {
  const key = limitsKey(workspaceId);
  try {
    await redis.del(key);
  } catch (error) {
    console.error(`[Billing] DEL failed for ${key}:`, error);
  }
}
