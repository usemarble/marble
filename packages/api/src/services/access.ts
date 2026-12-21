import { findMembership } from "@marble/auth/access";
import { findWorkspaceLimits } from "@marble/billing/server";
import { Redis } from "@upstash/redis";
import type { ServiceContext } from "../context";

export function redisFor({ env }: Pick<ServiceContext, "env">) {
  return new Redis({ url: env.REDIS_URL, token: env.REDIS_TOKEN });
}

/** The user's role in the workspace, or `null` if they are not a member. */
export function getMembership(
  ctx: Pick<ServiceContext, "db" | "env">,
  workspaceId: string,
  userId: string
) {
  return findMembership(
    { db: ctx.db, redis: redisFor(ctx) },
    workspaceId,
    userId
  );
}

/** The workspace's plan and limits right now, cached for a minute. */
export function getWorkspaceLimits(
  ctx: Pick<ServiceContext, "db" | "env">,
  workspaceId: string
) {
  return findWorkspaceLimits({ db: ctx.db, redis: redisFor(ctx) }, workspaceId);
}
