import { loadWorkspaceLimits } from "@marble/billing/server";
import type { DbClient } from "@marble/db";
import { invitation, member, subscription } from "@marble/db/schema";
import { APIError } from "better-auth/api";
import { and, count, eq, gt, inArray, isNull, or } from "drizzle-orm";

/** Billing can still be live even when payment problems remove paid access. */
export function ongoingSubscriptionFilter() {
  return and(
    isNull(subscription.endedAt),
    or(
      inArray(subscription.status, [
        "active",
        "trialing",
        "past_due",
        "incomplete",
        "unpaid",
        "paused",
      ]),
      and(
        eq(subscription.status, "canceled"),
        gt(subscription.currentPeriodEnd, new Date())
      )
    )
  );
}

/** Surface duplicate charges without letting diagnostic failures block webhooks. */
export async function reportDuplicateWorkspaceSubscriptions(
  db: DbClient,
  workspaceId: string
) {
  try {
    const found = await db.query.subscription.findMany({
      where: and(
        eq(subscription.workspaceId, workspaceId),
        ongoingSubscriptionFilter()
      ),
      columns: { polarId: true },
    });
    if (found.length > 1) {
      console.error("[Billing] Workspace has multiple ongoing subscriptions", {
        workspaceId,
        polarIds: found.map((row) => row.polarId),
      });
    }
  } catch (error) {
    console.error(
      "[Billing] Failed to report duplicate workspace subscriptions",
      {
        workspaceId,
        error,
      }
    );
  }
}

/**
 * Seats the workspace may occupy: its plan's, or its override's.
 *
 * Wired into the organization plugin's `membershipLimit`, which Better Auth
 * enforces when an invitation is accepted and when a member is added directly.
 */
export async function getWorkspaceMembershipLimit(
  db: DbClient,
  workspaceId: string
): Promise<number> {
  const { limits } = await loadWorkspaceLimits(db, workspaceId);
  return limits.maxMembers;
}

/**
 * Blocks an invitation the workspace has no seat for.
 *
 * Pending invitations count against the cap alongside members: without that, a
 * workspace on its last seat could send any number of invitations that each
 * pass this check individually and then all be accepted.
 */
export async function guardWorkspaceInviteSeat(
  db: DbClient,
  workspaceId: string
) {
  const { limits } = await loadWorkspaceLimits(db, workspaceId);

  if (!limits.features.inviteMembers) {
    throw new APIError("FORBIDDEN", {
      message: "Upgrade your plan to invite team members",
    });
  }

  const [memberRows, invitationRows] = await Promise.all([
    db
      .select({ value: count() })
      .from(member)
      .where(eq(member.organizationId, workspaceId)),
    db
      .select({ value: count() })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, workspaceId),
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, new Date())
        )
      ),
  ]);

  const seatsTaken =
    (memberRows[0]?.value ?? 0) + (invitationRows[0]?.value ?? 0);

  if (seatsTaken >= limits.maxMembers) {
    throw new APIError("FORBIDDEN", {
      message: `Your workspace includes ${limits.maxMembers} team member${
        limits.maxMembers === 1 ? "" : "s"
      }. Upgrade to add more.`,
    });
  }
}
