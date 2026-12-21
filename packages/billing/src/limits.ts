import {
  isSubscriptionActive,
  LIMIT_KEYS,
  type LimitKey,
  PLAN_LIMITS,
  type PlanLimits,
  type PlanType,
} from "./plans";

/**
 * A deal with one workspace: each set limit raises the plan's, a null keeps
 * it. Shaped like a `workspace_limit_override` row, so the row passes as is.
 */
export type LimitOverride = Partial<Record<LimitKey, number | null>> & {
  expiresAt: Date | null;
};

export interface BillingPeriod {
  start: Date;
  end: Date;
}

/** What a workspace may use right now, and the window its usage counts in. */
export interface WorkspaceLimits {
  plan: PlanType;
  limits: PlanLimits;
  period: BillingPeriod;
}

/**
 * The plan's limits with a live override on top. An override only ever
 * raises a limit, so upgrading never leaves a workspace below its new plan
 * and an upgrade prompt is always honest. An expired override is ignored
 * here rather than deleted, so a lapsed deal needs no cleanup job.
 */
export function resolveLimits(
  plan: PlanType,
  override?: LimitOverride | null,
  now: Date = new Date()
): PlanLimits {
  const base = PLAN_LIMITS[plan];
  if (!override || (override.expiresAt && override.expiresAt <= now)) {
    return base;
  }

  const limits = { ...base };
  for (const key of LIMIT_KEYS) {
    const value = override[key];
    if (value !== null && value !== undefined) {
      limits[key] = Math.max(base[key], value);
    }
  }
  return limits;
}

function clampedDate(year: number, month: number, day: number) {
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, lastDay));
}

/**
 * A paid workspace counts usage over its Polar billing period. Everyone else
 * gets a monthly window that starts on the day of the month the workspace was
 * created, or the calendar month when that is unknown.
 */
export function getBillingPeriod(
  subscription: {
    status?: string;
    cancelAtPeriodEnd?: boolean;
    currentPeriodStart?: Date | null;
    currentPeriodEnd?: Date | null;
  } | null,
  workspaceCreatedAt: Date | null,
  now: Date = new Date()
): BillingPeriod {
  if (
    isSubscriptionActive(subscription, now) &&
    subscription?.currentPeriodStart &&
    subscription.currentPeriodEnd
  ) {
    return {
      start: subscription.currentPeriodStart,
      end: subscription.currentPeriodEnd,
    };
  }

  if (!workspaceCreatedAt) {
    return {
      start: new Date(now.getFullYear(), now.getMonth(), 1),
      end: new Date(now.getFullYear(), now.getMonth() + 1, 1),
    };
  }

  const dayOfMonth = workspaceCreatedAt.getDate();
  let start = clampedDate(now.getFullYear(), now.getMonth(), dayOfMonth);
  if (start > now) {
    start = clampedDate(now.getFullYear(), now.getMonth() - 1, dayOfMonth);
  }
  return {
    start,
    end: clampedDate(start.getFullYear(), start.getMonth() + 1, dayOfMonth),
  };
}
