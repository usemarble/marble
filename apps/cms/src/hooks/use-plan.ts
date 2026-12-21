import { PLAN_LIMITS, type PlanLimits, type PlanType } from "@marble/billing";
import { useQuery } from "@tanstack/react-query";
import { useWorkspaceId } from "@/hooks/use-workspace-id";
import { orpc } from "@/lib/orpc";
import { useWorkspace } from "@/providers/workspace";

export function usePlan() {
  const { activeWorkspace } = useWorkspace();

  // The server resolves both, overrides included, so the dashboard shows the
  // limits the API actually enforces.
  const currentPlan: PlanType = activeWorkspace?.plan ?? "free";
  const planLimits: PlanLimits = activeWorkspace?.limits ?? PLAN_LIMITS.free;

  const currentMemberCount = activeWorkspace?.memberCount ?? 0;
  const canInvite =
    planLimits.features.inviteMembers &&
    currentMemberCount < planLimits.maxMembers;
  const remainingSlots = Math.max(
    0,
    planLimits.maxMembers - currentMemberCount
  );

  const canUseFeature = (feature: keyof PlanLimits["features"]) =>
    planLimits.features[feature];

  const workspaceId = useWorkspaceId();

  const { data } = useQuery(
    orpc.workspaces.metrics.usage.queryOptions({
      input: { workspaceId: workspaceId ?? "" },
      enabled: Boolean(workspaceId),
      staleTime: 1000 * 60 * 10,
    })
  );

  const isFreePlan = currentPlan === "free";
  const isHobbyPlan = currentPlan === "hobby";
  const isProPlan = currentPlan === "pro";

  return {
    currentPlan,
    planLimits,
    currentMemberCount,
    canInvite,
    remainingSlots,
    canUseFeature,
    isFreePlan,
    isHobbyPlan,
    isProPlan,
    currentMediaUsage: data?.media.total ?? 0,
    currentApiRequests: data?.api.totals.total ?? 0,
  };
}
