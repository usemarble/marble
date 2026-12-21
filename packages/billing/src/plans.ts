export type PlanType = "free" | "hobby" | "pro";

/** The numeric limits a workspace can be given more (or less) of than its plan. */
export const LIMIT_KEYS = [
  "maxAuthors",
  "maxMembers",
  "maxMediaStorage",
  "maxApiRequests",
  "maxWebhookEvents",
] as const;

export type LimitKey = (typeof LIMIT_KEYS)[number];

export interface PlanLimits extends Record<LimitKey, number> {
  features: {
    inviteMembers: boolean;
    shareDrafts: boolean;
    advancedReadability: boolean;
    aiAssistant: boolean;
    keywordOptimization: boolean;
    unlimitedPosts: boolean;
  };
}

export const PLAN_LIMITS: Record<PlanType, PlanLimits> = {
  free: {
    maxAuthors: 1,
    maxMembers: 1,
    maxMediaStorage: 1024,
    maxApiRequests: 5000,
    maxWebhookEvents: 100,
    features: {
      inviteMembers: true,
      shareDrafts: false,
      advancedReadability: false,
      aiAssistant: false,
      keywordOptimization: false,
      unlimitedPosts: true,
    },
  },
  hobby: {
    maxAuthors: 5,
    maxMembers: 5,
    maxMediaStorage: 5120,
    maxApiRequests: 25_000,
    maxWebhookEvents: 500,
    features: {
      inviteMembers: true,
      shareDrafts: true,
      advancedReadability: true,
      aiAssistant: true,
      keywordOptimization: false,
      unlimitedPosts: true,
    },
  },
  pro: {
    maxAuthors: Number.MAX_SAFE_INTEGER,
    maxMembers: 10,
    maxMediaStorage: 10_240,
    maxApiRequests: 50_000,
    maxWebhookEvents: 1000,
    features: {
      inviteMembers: true,
      shareDrafts: true,
      advancedReadability: true,
      aiAssistant: true,
      keywordOptimization: false,
      unlimitedPosts: true,
    },
  },
};

/**
 * Plans from cheapest to most expensive.
 *
 * The last entry has nothing to upsell to, which is what stops us telling a
 * customer on the top plan to "upgrade" when there is nowhere to upgrade to.
 */
export const PLAN_ORDER: readonly PlanType[] = ["free", "hobby", "pro"];

/** Whether a plan has a more expensive plan above it. */
export function hasHigherPlan(plan: PlanType): boolean {
  const index = PLAN_ORDER.indexOf(plan);
  return index >= 0 && index < PLAN_ORDER.length - 1;
}

/**
 * How long past `currentPeriodEnd` an `active`/`trialing` subscription keeps
 * its plan.
 *
 * Polar advances `currentPeriodEnd` on every cycle, so a period that ended well
 * in the past means we missed a webhook rather than that the customer is still
 * entitled. The window is wide enough that a merely slow or retried webhook
 * never interrupts a paying customer, and narrow enough that a dropped
 * `subscription.revoked` cannot grant a paid plan indefinitely.
 */
const SUBSCRIPTION_ACCESS_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

function toDate(value?: string | Date | null): Date | null {
  if (!value) {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Returns true when a subscription should grant its paid plan limits.
 */
export function isSubscriptionActive(
  subscription?: {
    status?: string;
    cancelAtPeriodEnd?: boolean;
    currentPeriodEnd?: string | Date | null;
  } | null,
  now: Date = new Date()
): boolean {
  if (!subscription) {
    return false;
  }

  const { status, cancelAtPeriodEnd } = subscription;
  const periodEnd = toDate(subscription.currentPeriodEnd);
  const isCurrent = status === "active" || status === "trialing";

  // Polar keeps a subscription `trialing`/`active` after a cancellation is
  // scheduled, but this app has also historically written `canceled` for that
  // same state, so both spellings are honoured.
  const isScheduledCancel = status === "canceled" && cancelAtPeriodEnd === true;

  if (!(isCurrent || isScheduledCancel)) {
    return false;
  }

  // Without a usable period end there is no way to tell whether access has
  // lapsed, and granting it would reopen the stale-row hole this bound exists
  // to close. The column is NOT NULL, so this only catches malformed input.
  if (!periodEnd) {
    return false;
  }

  // A scheduled cancellation has an authoritative end date - honour it exactly,
  // with no grace, because the customer chose it and Polar revokes on it.
  if (cancelAtPeriodEnd) {
    return periodEnd.getTime() > now.getTime();
  }

  return periodEnd.getTime() + SUBSCRIPTION_ACCESS_GRACE_MS > now.getTime();
}

/**
 * The newest subscription that grants paid access right now, or `null`.
 *
 * Duplicate subscriptions do happen (concurrent checkouts, changes made in
 * Polar directly), so a newer row that no longer grants access must not hide
 * an older one that still does. Pass rows newest first.
 */
export function findEntitledSubscription<
  T extends {
    status?: string;
    cancelAtPeriodEnd?: boolean;
    currentPeriodEnd?: string | Date | null;
  },
>(newestFirst: readonly T[], now: Date = new Date()): T | null {
  return newestFirst.find((row) => isSubscriptionActive(row, now)) ?? null;
}

/**
 * Resolves the active billing plan for a workspace subscription.
 */
export function getWorkspacePlan(
  subscription?: {
    plan?: string;
    status?: string;
    cancelAtPeriodEnd?: boolean;
    currentPeriodEnd?: string | Date | null;
  } | null,
  now: Date = new Date()
): PlanType {
  if (!subscription?.plan || !isSubscriptionActive(subscription, now)) {
    return "free";
  }

  const plan = subscription.plan.toLowerCase();
  if (plan === "pro" || plan === "hobby") {
    return plan;
  }

  return "free";
}

/**
 * Checks whether a plan includes a named feature.
 */
export function canPerformAction(
  plan: PlanType,
  action: keyof PlanLimits["features"]
): boolean {
  return PLAN_LIMITS[plan].features[action];
}
