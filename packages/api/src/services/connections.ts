import { revokeOAuthGrant } from "@marble/auth/oauth";
import { oauthClient, oauthConsent, user } from "@marble/db/schema";
import { connectorOrigin } from "@marble/utils/connector-origin";
import { and, desc, eq } from "drizzle-orm";
import type { ServiceContext } from "../context";
import { redisFor } from "./access";

/**
 * Connections are OAuth grants: one consent row per application, user and
 * workspace. Members see and revoke their own; owners and admins see and can
 * revoke every grant in the workspace. Tokens and client secrets never leave
 * the database.
 */
export class ConnectionError extends Error {
  readonly status: 403 | 404;
  constructor(status: 403 | 404, message: string) {
    super(message);
    this.status = status;
  }
}

function canManageAll(role: string) {
  return role === "owner" || role === "admin";
}

export async function listConnections(
  ctx: ServiceContext,
  workspaceId: string,
  viewer: { userId: string; role: string }
) {
  const rows = await ctx.db
    .select({
      id: oauthConsent.id,
      scopes: oauthConsent.scopes,
      createdAt: oauthConsent.createdAt,
      updatedAt: oauthConsent.updatedAt,
      clientName: oauthClient.name,
      clientId: oauthClient.clientId,
      redirects: oauthClient.redirectUris,
      clientUri: oauthClient.uri,
      clientIcon: oauthClient.icon,
      userId: user.id,
      userName: user.name,
      userEmail: user.email,
      userImage: user.image,
    })
    .from(oauthConsent)
    .innerJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
    .innerJoin(user, eq(user.id, oauthConsent.userId))
    .where(
      and(
        eq(oauthConsent.referenceId, workspaceId),
        canManageAll(viewer.role)
          ? undefined
          : eq(oauthConsent.userId, viewer.userId)
      )
    )
    .orderBy(desc(oauthConsent.updatedAt));

  return rows.map((row) => ({
    id: row.id,
    application: {
      name: row.clientName ?? "Unnamed application",
      uri: row.clientUri,
      icon: row.clientIcon,
      origin: connectorOrigin(
        row.clientId,
        row.redirects.length === 1 ? (row.redirects[0] ?? null) : null
      ),
    },
    connectedBy: {
      id: row.userId,
      name: row.userName,
      email: row.userEmail,
      image: row.userImage,
    },
    scopes: row.scopes,
    authorizedAt: row.createdAt,
    updatedAt: row.updatedAt,
    isMine: row.userId === viewer.userId,
  }));
}

export async function revokeConnection(
  ctx: ServiceContext,
  workspaceId: string,
  viewer: { userId: string; role: string },
  connectionId: string
) {
  const grant = await ctx.db.query.oauthConsent.findFirst({
    where: and(
      eq(oauthConsent.id, connectionId),
      eq(oauthConsent.referenceId, workspaceId)
    ),
    columns: { clientId: true, userId: true },
  });
  if (!grant?.userId) {
    throw new ConnectionError(404, "Connection not found");
  }
  if (grant.userId !== viewer.userId && !canManageAll(viewer.role)) {
    throw new ConnectionError(
      403,
      "Only owners and admins can revoke another member's connection"
    );
  }

  await revokeOAuthGrant(ctx.db, redisFor(ctx), {
    clientId: grant.clientId,
    userId: grant.userId,
    workspaceId,
  });
  ctx.log.set({
    connection: { revoked: connectionId, clientId: grant.clientId },
  });
}
