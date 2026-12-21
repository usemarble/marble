import type { DbClient } from "@marble/db";
import { subscription, workspace } from "@marble/db/schema";
import type { Redis } from "@upstash/redis";
import { desc, eq, inArray } from "drizzle-orm";
import {
  getBillingPeriod,
  resolveLimits,
  type WorkspaceLimits,
} from "./limits";
import { findEntitledSubscription, getWorkspacePlan } from "./plans";

/**
 * What a workspace may use right now, and the moment that answer next changes
 * on its own: the end of the usage period or an override's expiry. Without an
 * explicit `at`, "now" is read after the query returns, so a slow lookup that
 * crosses a period boundary still resolves the new period.
 */
async function readWorkspaceLimits(
  db: DbClient,
  workspaceId: string,
  at?: Date
): Promise<{ limits: WorkspaceLimits; changesAt: Date }> {
  const found = await db.query.workspace.findFirst({
    where: eq(workspace.id, workspaceId),
    columns: { createdAt: true },
    with: {
      subscriptions: {
        where: inArray(subscription.status, ["active", "trialing", "canceled"]),
        orderBy: desc(subscription.createdAt),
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

  const now = at ?? new Date();
  const entitled = findEntitledSubscription(found?.subscriptions ?? [], now);
  const plan = getWorkspacePlan(entitled, now);
  const override = found?.limitOverride;
  const period = getBillingPeriod(entitled, found?.createdAt ?? null, now);
  const overrideEnds =
    override?.expiresAt && override.expiresAt > now ? override.expiresAt : null;

  return {
    limits: { plan, limits: resolveLimits(plan, override, now), period },
    changesAt:
      overrideEnds && overrideEnds < period.end ? overrideEnds : period.end,
  };
}

/**
 * The plan, limits and usage window a workspace has right now, read fresh from
 * the database. Write paths that enforce a limit use this; request paths use
 * the cached `findWorkspaceLimits`.
 */
export async function loadWorkspaceLimits(
  db: DbClient,
  workspaceId: string,
  now?: Date
): Promise<WorkspaceLimits> {
  return (await readWorkspaceLimits(db, workspaceId, now)).limits;
}

type LimitsCache = Pick<Redis, "get" | "set" | "del">;

const limitsKey = (workspaceId: string) => `limits:${workspaceId}`;

/**
 * Plan changes and override edits clear the key, so the TTL only bounds how
 * long a missed clear (or a hand-edited override row) takes to apply.
 */
const TTL_SECONDS = 60;

/**
 * Never cache limits past the moment they change on their own. The API
 * re-seeds its usage counter from the cached period when the counter expires
 * at the period boundary, so a stale period would count last month's requests
 * against the new one; an expired override would keep its cap. Measured when
 * the entry is written, not when the read started. A moment already passed (a
 * renewal webhook running late) is held for a second, so it is reread at most
 * that often.
 */
function ttlUntil(changesAt: Date) {
  const seconds = Math.floor((changesAt.getTime() - Date.now()) / 1000);
  return Math.max(1, Math.min(TTL_SECONDS, seconds));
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

  const { limits, changesAt } = await readWorkspaceLimits(db, workspaceId);
  try {
    await redis.set(key, limits, { ex: ttlUntil(changesAt) });
  } catch (error) {
    console.error(`[Billing] SET failed for ${key}:`, error);
  }
  return limits;
}

/** Drops the cached limits; false when Redis could not be reached. */
export async function clearWorkspaceLimits(
  redis: LimitsCache,
  workspaceId: string
): Promise<boolean> {
  const key = limitsKey(workspaceId);
  try {
    await redis.del(key);
    return true;
  } catch (error) {
    console.error(`[Billing] DEL failed for ${key}:`, error);
    return false;
  }
}
