import type { PlanType } from "./plans";

/**
 * How far past its API request and webhook event limits a plan keeps being
 * served, as a percentage of the limit. Paid plans get room for the
 * limit-reached email to reach someone before their site stops working.
 */
export const USAGE_GRACE_PERCENT: Record<PlanType, number> = {
  free: 0,
  hobby: 10,
  pro: 20,
};

/** Usage alerts in the order they fire. Stored as the `UsageAlertKind` enum. */
export type UsageAlertKind = "warning" | "critical" | "exhausted" | "paused";

/** A metered limit and the usage at which it stops being served. */
export interface UsageMeter {
  limit: number;
  /** The limit plus the plan's grace. Usage at or past this is blocked. */
  blockedAt: number;
}

export function getUsageMeter(plan: PlanType, limit: number): UsageMeter {
  return {
    limit,
    blockedAt: limit + Math.floor((limit * USAGE_GRACE_PERCENT[plan]) / 100),
  };
}

/**
 * The alert that one more use crosses, given `used` so far. Highest first, so
 * on a plan without grace reaching the limit is "paused", not "exhausted".
 */
export function getCrossedUsageAlert(
  { limit, blockedAt }: UsageMeter,
  used: number
): UsageAlertKind | undefined {
  const thresholds: [UsageAlertKind, number][] = [
    ["paused", blockedAt],
    ["exhausted", limit],
    ["critical", limit * 0.9],
    ["warning", limit * 0.75],
  ];
  return thresholds.find(([, at]) => used < at && used + 1 >= at)?.[0];
}
