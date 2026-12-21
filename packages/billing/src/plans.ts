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

/**
 * Checks whether another member can be invited under the plan's member limit.
 */
export function canInviteMoreMembers(
  plan: PlanType,
  currentMemberCount: number
): boolean {
  const limits = PLAN_LIMITS[plan];
  return (
    currentMemberCount < limits.maxMembers && limits.features.inviteMembers
  );
}

/**
 * Returns the number of remaining member seats for a plan.
 */
export function getRemainingMemberSlots(
  plan: PlanType,
  currentMemberCount: number
): number {
  return Math.max(0, PLAN_LIMITS[plan].maxMembers - currentMemberCount);
}

/**
 * Returns all configured limits for a plan.
 */
export function getPlanLimits(plan: PlanType): PlanLimits {
  return PLAN_LIMITS[plan];
}

/**
 * Compares workspace usage values against the limits for a plan.
 */
export function isOverLimit(
  plan: PlanType,
  usage: {
    authors?: number;
    members?: number;
    mediaStorage?: number;
    apiRequests?: number;
    webhookEvents?: number;
  }
): {
  isOver: boolean;
  violations: string[];
} {
  const limits = PLAN_LIMITS[plan];
  const violations: string[] = [];

  if (usage.members && usage.members > limits.maxMembers) {
    violations.push(
      `Member count (${usage.members}) exceeds limit (${limits.maxMembers})`
    );
  }

  if (usage.authors && usage.authors > limits.maxAuthors) {
    violations.push(
      `Author count (${usage.authors}) exceeds limit (${limits.maxAuthors})`
    );
  }

  if (usage.mediaStorage && usage.mediaStorage > limits.maxMediaStorage) {
    violations.push(
      `Media storage (${usage.mediaStorage}MB) exceeds limit (${limits.maxMediaStorage}MB)`
    );
  }

  if (
    usage.apiRequests &&
    limits.maxApiRequests > 0 &&
    usage.apiRequests > limits.maxApiRequests
  ) {
    violations.push(
      `API requests (${usage.apiRequests}) exceed limit (${limits.maxApiRequests})`
    );
  }

  if (usage.webhookEvents && usage.webhookEvents > limits.maxWebhookEvents) {
    violations.push(
      `Webhook events (${usage.webhookEvents}) exceed limit (${limits.maxWebhookEvents})`
    );
  }

  return {
    isOver: violations.length > 0,
    violations,
  };
}
