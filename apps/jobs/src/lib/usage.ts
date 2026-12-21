import {
  type BillingPeriod,
  hasHigherPlan,
  type PlanType,
} from "@marble/billing";
import { loadWorkspaceLimits } from "@marble/billing/server";
import { createRecordId } from "@marble/db/id";
import { isPgUniqueViolation } from "@marble/db/pg-errors";
import {
  member,
  usageAlert,
  usageEvent,
  user,
  workspaceNotificationPreferences,
} from "@marble/db/schema";
import { sendUsageLimitEmail } from "@marble/email";
import { and, count, eq, gte, inArray, isNull, lt, or } from "drizzle-orm";
import { Resend } from "resend";
import { USAGE_ALERT_THRESHOLDS } from "@/lib/constants";
import type { DbClient } from "@/lib/db";

type UsageAlertKind = keyof typeof USAGE_ALERT_THRESHOLDS;

interface WebhookUsageCheck {
  allowed: boolean;
  currentUsage: number;
  limit: number;
  period: BillingPeriod;
  /** Drives whether an alert can honestly suggest upgrading. */
  plan: PlanType;
  alertKind?: UsageAlertKind;
}

const USAGE_ALERT_UNIQUE =
  "usage_alert_workspaceId_type_kind_periodStart_periodEnd_key";

function getCrossedAlertKind(
  currentUsage: number,
  nextUsage: number,
  limit: number
): UsageAlertKind | undefined {
  if (limit <= 0) {
    return;
  }

  const currentPercentage = (currentUsage / limit) * 100;
  const nextPercentage = (nextUsage / limit) * 100;

  if (
    nextPercentage >= USAGE_ALERT_THRESHOLDS.exhausted &&
    currentPercentage < USAGE_ALERT_THRESHOLDS.exhausted
  ) {
    return "exhausted";
  }

  if (
    nextPercentage >= USAGE_ALERT_THRESHOLDS.critical &&
    currentPercentage < USAGE_ALERT_THRESHOLDS.critical
  ) {
    return "critical";
  }

  if (
    nextPercentage >= USAGE_ALERT_THRESHOLDS.warning &&
    currentPercentage < USAGE_ALERT_THRESHOLDS.warning
  ) {
    return "warning";
  }
}

export async function checkWebhookUsage(
  db: DbClient,
  workspaceId: string
): Promise<WebhookUsageCheck> {
  const { plan, limits, period } = await loadWorkspaceLimits(db, workspaceId);
  const limit = limits.maxWebhookEvents;

  const [countResult] = await db
    .select({ count: count() })
    .from(usageEvent)
    .where(
      and(
        eq(usageEvent.workspaceId, workspaceId),
        eq(usageEvent.type, "webhook_delivery"),
        gte(usageEvent.createdAt, period.start),
        lt(usageEvent.createdAt, period.end)
      )
    );

  const currentUsage = countResult?.count ?? 0;

  return {
    allowed: currentUsage < limit,
    currentUsage,
    limit,
    period,
    plan,
    alertKind: getCrossedAlertKind(currentUsage, currentUsage + 1, limit),
  };
}

export async function recordWebhookUsage(
  db: DbClient,
  workspaceId: string,
  endpoint: string
) {
  await db.insert(usageEvent).values({
    id: createRecordId(),
    type: "webhook_delivery",
    workspaceId,
    endpoint,
  });
}

export async function sendWebhookUsageAlert(
  db: DbClient,
  {
    resendApiKey,
    workspaceId,
    kind,
    usageAmount,
    limitAmount,
    period,
    plan,
  }: {
    resendApiKey?: string;
    workspaceId: string;
    kind: UsageAlertKind;
    usageAmount: number;
    limitAmount: number;
    period: BillingPeriod;
    plan: PlanType;
  }
) {
  if (!resendApiKey) {
    console.warn(
      "[WebhookUsage] RESEND_API_KEY not configured, skipping alert"
    );
    return;
  }

  // Owner plus admins: a plain member can neither raise the limit nor change
  // the plan, so the alert would be noise they cannot act on.
  const recipients = await db
    .select({
      email: user.email,
      name: user.name,
    })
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

  if (recipients.length === 0) {
    console.warn(
      `[WebhookUsage] No alertable owner or admin found for workspace ${workspaceId}`
    );
    return;
  }

  let alert: { id: string };

  try {
    const [created] = await db
      .insert(usageAlert)
      .values({
        id: createRecordId(),
        workspaceId,
        type: "webhook_delivery",
        kind,
        periodStart: period.start,
        periodEnd: period.end,
        emailSentTo: recipients.map((r) => r.email).join(", "),
      })
      .returning({ id: usageAlert.id });

    if (!created) {
      console.error("[WebhookUsage] Failed to reserve usage alert");
      return;
    }

    alert = created;
  } catch (error) {
    if (isPgUniqueViolation(error, USAGE_ALERT_UNIQUE)) {
      return;
    }
    console.error("[WebhookUsage] Failed to reserve usage alert:", error);
    return;
  }

  try {
    const resend = new Resend(resendApiKey);
    await sendUsageLimitEmail(resend, {
      userEmail: recipients.map((r) => r.email),
      // Only greet by name when there is exactly one reader.
      userName:
        recipients.length === 1
          ? (recipients[0]?.name ?? undefined)
          : undefined,
      featureName: "Webhook Events",
      usageAmount,
      limitAmount,
      workspaceId,
      canUpgrade: hasHigherPlan(plan),
      resetsAt: period.end,
    });
    console.log(
      `[WebhookUsage] Sent ${kind} usage email for workspace ${workspaceId}`
    );
  } catch (error) {
    await db
      .delete(usageAlert)
      .where(eq(usageAlert.id, alert.id))
      .catch((deleteError) => {
        console.error(
          "[WebhookUsage] Failed to clear usage alert reservation:",
          deleteError
        );
      });

    console.error("[WebhookUsage] Failed to send threshold email:", error);
  }
}
