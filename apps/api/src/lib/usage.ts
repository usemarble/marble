import {
  type BillingPeriod,
  hasHigherPlan,
  type PlanType,
  type WorkspaceLimits,
} from "@marble/billing";
import {
  findWorkspaceLimits,
  loadWorkspaceLimits,
} from "@marble/billing/server";
import {
  member,
  usageEvent,
  user,
  workspaceNotificationPreferences,
} from "@marble/db/schema";
import { sendUsageLimitEmail } from "@marble/email";
import { Redis } from "@upstash/redis/cloudflare";
import { and, count, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { Resend } from "resend";
import type { DbClient } from "@/lib/db";

const USAGE_KEY_PREFIX = "usage:api";

export interface UsageCheckResult {
  allowed: boolean;
  currentUsage: number;
  limit: number;
  percentage: number;
  plan: PlanType;
  /** When this limit resets, so alerts can name the date. */
  periodEnd: Date;
  thresholdCrossed?: 75 | 90 | 100;
}

/** `currentUsage` requests were made before this one. */
function toUsageCheck(
  currentUsage: number,
  { plan, limits, period }: WorkspaceLimits
): UsageCheckResult {
  const limit = limits.maxApiRequests;
  const percentage = limit > 0 ? (currentUsage / limit) * 100 : 0;
  const nextPercentage = limit > 0 ? ((currentUsage + 1) / limit) * 100 : 0;

  let thresholdCrossed: 75 | 90 | 100 | undefined;
  if (nextPercentage >= 100 && percentage < 100) {
    thresholdCrossed = 100;
  } else if (nextPercentage >= 90 && percentage < 90) {
    thresholdCrossed = 90;
  } else if (nextPercentage >= 75 && percentage < 75) {
    thresholdCrossed = 75;
  }

  return {
    allowed: currentUsage < limit,
    currentUsage,
    limit,
    percentage,
    plan,
    periodEnd: period.end,
    thresholdCrossed,
  };
}

async function countPeriodRequests(
  db: DbClient,
  workspaceId: string,
  period: BillingPeriod
): Promise<number> {
  const [countResult] = await db
    .select({ count: count() })
    .from(usageEvent)
    .where(
      and(
        eq(usageEvent.workspaceId, workspaceId),
        eq(usageEvent.type, "api_request"),
        gte(usageEvent.createdAt, period.start),
        lt(usageEvent.createdAt, period.end)
      )
    );
  return countResult?.count ?? 0;
}

async function seedUsageCounterIfMissing(
  redis: Redis,
  db: DbClient,
  workspaceId: string,
  period: BillingPeriod
): Promise<void> {
  const used = await countPeriodRequests(db, workspaceId, period);
  const counterKey = `${USAGE_KEY_PREFIX}:${workspaceId}`;
  const ttl = Math.max(
    1,
    Math.floor((period.end.getTime() - Date.now()) / 1000)
  );
  await redis.set(counterKey, used, { ex: ttl, nx: true });
}

export async function checkApiUsage(
  db: DbClient,
  workspaceId: string,
  redisCredentials?: { url: string; token: string }
): Promise<UsageCheckResult> {
  if (!redisCredentials) {
    return checkApiUsageFromDb(db, workspaceId);
  }

  const redis = new Redis({
    url: redisCredentials.url,
    token: redisCredentials.token,
  });

  try {
    let workspaceLimits = await findWorkspaceLimits({ db, redis }, workspaceId);
    const counterKey = `${USAGE_KEY_PREFIX}:${workspaceId}`;

    if (!(await redis.exists(counterKey))) {
      // The counter lives until its period ends, far longer than the cached
      // limits, so seed it from the period the database says is current now.
      workspaceLimits = await loadWorkspaceLimits(db, workspaceId);
      await seedUsageCounterIfMissing(
        redis,
        db,
        workspaceId,
        workspaceLimits.period
      );
    }
    const currentUsage = (await redis.incr(counterKey)) - 1;

    return toUsageCheck(currentUsage, workspaceLimits);
  } catch (err) {
    console.error("[ApiUsage] Redis error, falling back to DB:", err);
    return checkApiUsageFromDb(db, workspaceId);
  }
}

async function checkApiUsageFromDb(
  db: DbClient,
  workspaceId: string
): Promise<UsageCheckResult> {
  const workspaceLimits = await loadWorkspaceLimits(db, workspaceId);
  const currentUsage = await countPeriodRequests(
    db,
    workspaceId,
    workspaceLimits.period
  );
  return toUsageCheck(currentUsage, workspaceLimits);
}

/**
 * Who hears about a usage limit: the owner plus admins.
 *
 * Plain members are excluded because they can neither raise the limit nor
 * change the plan, so the alert would be noise they cannot act on. Anyone who
 * turned `usageAlerts` off is respected.
 */
export async function getUsageAlertRecipients(
  db: DbClient,
  workspaceId: string
): Promise<{ email: string; name: string | null }[]> {
  return await db
    .select({ email: user.email, name: user.name })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .leftJoin(
      workspaceNotificationPreferences,
      eq(workspaceNotificationPreferences.memberId, member.id)
    )
    .where(
      and(
        eq(member.organizationId, workspaceId),
        inArray(member.role, ["owner", "admin"]),
        or(
          isNull(workspaceNotificationPreferences.id),
          eq(workspaceNotificationPreferences.usageAlerts, true)
        )
      )
    );
}

export async function notifyApiUsageThreshold(
  resendApiKey: string,
  db: DbClient,
  workspaceId: string,
  threshold: 75 | 90 | 100,
  currentUsage: number,
  limit: number,
  plan: PlanType,
  periodEnd: Date
): Promise<void> {
  const recipients = await getUsageAlertRecipients(db, workspaceId);

  if (recipients.length === 0) {
    console.warn(
      `[ApiUsage] No alertable owner or admin for workspace ${workspaceId}, skipping notification`
    );
    return;
  }

  try {
    const resend = new Resend(resendApiKey);
    await sendUsageLimitEmail(resend, {
      userEmail: recipients.map((recipient) => recipient.email),
      // Only greet by name when there is exactly one reader.
      userName:
        recipients.length === 1
          ? (recipients[0]?.name ?? undefined)
          : undefined,
      featureName: "API Requests",
      usageAmount: currentUsage,
      limitAmount: limit,
      workspaceId,
      canUpgrade: hasHigherPlan(plan),
      resetsAt: periodEnd,
    });
    console.log(
      `[ApiUsage] Sent ${threshold}% threshold email to ${recipients.length} recipient(s) for workspace ${workspaceId}`
    );
  } catch (error) {
    console.error("[ApiUsage] Failed to send threshold notification:", error);
  }
}
