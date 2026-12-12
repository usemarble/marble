import type { DbClient } from "@marble/db";
import { createRecordId } from "@marble/db/id";
import {
  jwks,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  verification,
} from "@marble/db/schema";
import type { Redis } from "@upstash/redis";
import { and, eq, gt, like } from "drizzle-orm";
import {
  decodeProtectedHeader,
  importJWK,
  type JWTPayload,
  jwtVerify,
} from "jose";
import { findMembership } from "./access";

/**
 * OAuth for Marble's MCP server (MAB-202). Better Auth on the API Worker is the
 * authorization server; MCP clients receive JWT access tokens bound to one
 * workspace and to the MCP resource.
 *
 * Scope names follow `resource:action` with no `mcp:` prefix so the same names
 * can grant access to other surfaces later.
 */
export const CONTENT_READ_SCOPE = "content:read";
export const CONTENT_WRITE_SCOPE = "content:write";
export const OFFLINE_ACCESS_SCOPE = "offline_access";

export const OAUTH_SCOPES = [
  CONTENT_READ_SCOPE,
  CONTENT_WRITE_SCOPE,
  OFFLINE_ACCESS_SCOPE,
] as const;

export type OAuthScope = (typeof OAUTH_SCOPES)[number];

/** The access-token claim carrying the workspace the grant is bound to. */
export const WORKSPACE_CLAIM = "workspace_id";

const JWT_SHAPE = /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/;

/**
 * True for a value shaped like a JWT. Marble API keys (`mpk_`/`msk_`) never
 * match, so the API can tell the two credentials apart before looking either
 * up. Shape is only a routing hint: a JWT that fails verification is rejected,
 * never retried as an API key.
 */
export function looksLikeJwt(value: string) {
  return JWT_SHAPE.test(value);
}

/**
 * How long a revocation marker outlives the revocation: longer than any access
 * token issued before it can live (one hour).
 */
const REVOCATION_MARKER_TTL_MS = 2 * 60 * 60 * 1000;

function revocationMarkerId(grant: {
  clientId: string;
  userId: string;
  workspaceId: string;
}) {
  return `oauth-grant-revoked:${grant.clientId}:${grant.userId}:${grant.workspaceId}`;
}

/**
 * Access-token `iat` has whole-second precision, so a token issued in the same
 * second as a revocation can't be told apart from one issued just before it.
 * Before issuing tokens to a client, wait out the rest of any second in which
 * one of its grants was revoked. Revocations are rare, so this almost never
 * waits, and when it does it's for under a second.
 */
export async function waitPastRecentRevocation(
  db: DbClient,
  clientId: string | null
) {
  const now = Date.now();
  const currentSecond = Math.floor(now / 1000) * 1000;
  // With no client id to go on, any client's recent revocation counts.
  const prefix = clientId
    ? `oauth-grant-revoked:${clientId}:`
    : "oauth-grant-revoked:";
  const recent = await db
    .select({ value: verification.value })
    .from(verification)
    .where(
      and(
        like(verification.identifier, `${prefix}%`),
        gt(verification.expiresAt, new Date(now))
      )
    );
  if (recent.some((row) => Number(row.value) >= currentSecond)) {
    await new Promise((resolve) =>
      setTimeout(resolve, currentSecond + 1000 - now + 5)
    );
  }
}

/**
 * The client a token request is for: `client_id` in the form body, or the
 * user part of HTTP Basic client authentication (RFC 6749 section 2.3.1,
 * where the id is form-encoded before base64). Null when neither is present.
 */
export function tokenRequestClientId(
  body: unknown,
  authorization: string | null | undefined
): string | null {
  const fromBody =
    body && typeof body === "object"
      ? (body as Record<string, unknown>).client_id
      : undefined;
  if (typeof fromBody === "string" && fromBody) {
    return fromBody;
  }
  const match = /^Basic\s+(\S+)$/i.exec(authorization?.trim() ?? "");
  if (!match?.[1]) {
    return null;
  }
  try {
    const decoded = atob(match[1]);
    const separator = decoded.indexOf(":");
    const user = separator === -1 ? decoded : decoded.slice(0, separator);
    const clientId = decodeURIComponent(user.replace(/\+/g, " "));
    return clientId || null;
  } catch {
    return null;
  }
}

export function parseScopes(scope: unknown): string[] {
  return typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
}

export interface OAuthActor {
  userId: string;
  workspaceId: string;
  clientId: string;
  scopes: string[];
  /** The member's current role in the workspace. */
  role: string;
  /** Identifies the grant: the consent row the token was issued under. */
  grantId: string;
}

export type OAuthVerificationResult =
  | { ok: true; actor: OAuthActor }
  | {
      ok: false;
      error: "invalid_token";
      description: string;
    };

const invalid = (description: string): OAuthVerificationResult => ({
  ok: false,
  error: "invalid_token",
  description,
});

async function verifySignature(
  db: DbClient,
  token: string,
  issuer: string,
  audience: string
): Promise<JWTPayload | null> {
  let kid: string | undefined;
  try {
    kid = decodeProtectedHeader(token).kid;
  } catch {
    return null;
  }
  if (!kid) {
    return null;
  }

  const key = await db.query.jwks.findFirst({
    where: eq(jwks.id, kid),
    columns: { publicKey: true, alg: true, expiresAt: true },
  });
  if (!key || (key.expiresAt && key.expiresAt < new Date())) {
    return null;
  }

  try {
    const alg = key.alg ?? "EdDSA";
    const publicKey = await importJWK(JSON.parse(key.publicKey), alg);
    const { payload } = await jwtVerify(token, publicKey, {
      issuer,
      audience,
      algorithms: [alg],
      typ: "at+jwt",
      requiredClaims: ["sub", "azp", "exp", "iat"],
    });
    return payload;
  } catch {
    return null;
  }
}

/**
 * Verifies an MCP access token and resolves who it acts for, right now.
 *
 * Beyond signature, issuer, audience and expiry this checks durable state on
 * every request, so revocation and membership changes apply to tokens that are
 * still unexpired:
 * - the grant (the consent row for this client, user and workspace) still
 *   exists, and was created no later than the token. Revoking deletes the
 *   row and records when, so a reconnect creates a newer grant that older
 *   tokens can't use, even within the same second;
 * - the token's scopes are still within the grant's scopes;
 * - the user is still a member of the workspace.
 */
export async function verifyOAuthAccessToken({
  db,
  redis,
  token,
  issuer,
  audience,
}: {
  db: DbClient;
  redis: Redis;
  token: string;
  issuer: string;
  audience: string;
}): Promise<OAuthVerificationResult> {
  const payload = await verifySignature(db, token, issuer, audience);
  if (!payload) {
    return invalid("The access token is invalid or expired.");
  }

  const userId = payload.sub;
  const clientId = typeof payload.azp === "string" ? payload.azp : null;
  const workspaceId = payload[WORKSPACE_CLAIM];
  if (!(userId && clientId) || typeof workspaceId !== "string") {
    return invalid("The access token is not bound to a workspace.");
  }

  const scopes = parseScopes(payload.scope);
  const grant = await db.query.oauthConsent.findFirst({
    where: and(
      eq(oauthConsent.clientId, clientId),
      eq(oauthConsent.userId, userId),
      eq(oauthConsent.referenceId, workspaceId)
    ),
    columns: { id: true, scopes: true, createdAt: true },
  });
  if (!grant) {
    return invalid("This connection was revoked. Reconnect to Marble.");
  }
  // Consent rows are stored at whole seconds, like `iat`.
  const grantCreatedAt = Math.floor(grant.createdAt.getTime() / 1000);
  if (typeof payload.iat !== "number" || payload.iat < grantCreatedAt) {
    return invalid("This connection was revoked. Reconnect to Marble.");
  }
  // A grant recreated within the same second as a revocation shares its
  // rounded creation time with tokens from the revoked grant, so revocation
  // also leaves a marker, kept in milliseconds, that older tokens fail. New
  // tokens are never issued in that second (`waitPastRecentRevocation`).
  const markers = await db
    .select({ value: verification.value })
    .from(verification)
    .where(
      and(
        eq(
          verification.identifier,
          revocationMarkerId({ clientId, userId, workspaceId })
        ),
        gt(verification.expiresAt, new Date())
      )
    );
  const revokedAt = Math.max(0, ...markers.map((m) => Number(m.value) || 0));
  if (payload.iat * 1000 <= revokedAt) {
    return invalid("This connection was revoked. Reconnect to Marble.");
  }
  if (!scopes.every((scope) => grant.scopes.includes(scope))) {
    return invalid("The connection's permissions changed. Reconnect.");
  }

  const membership = await findMembership({ db, redis }, workspaceId, userId);
  if (!membership) {
    return invalid("You no longer have access to this workspace.");
  }

  return {
    ok: true,
    actor: {
      userId,
      workspaceId,
      clientId,
      scopes,
      role: membership.role,
      grantId: grant.id,
    },
  };
}

/**
 * Revokes one grant: removes the consent row and records the revocation time
 * (which immediately invalidates every access token issued under it, see
 * `verifyOAuthAccessToken`), and revokes its refresh and stored access tokens
 * so it can't be refreshed.
 */
export async function revokeOAuthGrant(
  db: DbClient,
  grant: { clientId: string; userId: string; workspaceId: string }
) {
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.insert(verification).values({
      id: createRecordId(),
      identifier: revocationMarkerId(grant),
      value: String(now.getTime()),
      expiresAt: new Date(now.getTime() + REVOCATION_MARKER_TTL_MS),
      createdAt: now,
      updatedAt: now,
    });
    await tx
      .delete(oauthConsent)
      .where(
        and(
          eq(oauthConsent.clientId, grant.clientId),
          eq(oauthConsent.userId, grant.userId),
          eq(oauthConsent.referenceId, grant.workspaceId)
        )
      );
    // Tokens are deleted, not marked revoked. Better Auth treats a revoked
    // refresh token presented again as a replay and invalidates every refresh
    // token of that client and user, which would also cut off the same app's
    // connections to other workspaces. A deleted one is simply not found.
    await tx
      .delete(oauthAccessToken)
      .where(
        and(
          eq(oauthAccessToken.clientId, grant.clientId),
          eq(oauthAccessToken.userId, grant.userId),
          eq(oauthAccessToken.referenceId, grant.workspaceId)
        )
      );
    await tx
      .delete(oauthRefreshToken)
      .where(
        and(
          eq(oauthRefreshToken.clientId, grant.clientId),
          eq(oauthRefreshToken.userId, grant.userId),
          eq(oauthRefreshToken.referenceId, grant.workspaceId)
        )
      );
  });
}

const CIMD_MAX_BYTES = 64 * 1024;

/** Reads a body, cancelling it as soon as it passes `limit` bytes. */
async function readLimited(response: Response, limit: number) {
  if (!response.body) {
    return new Uint8Array();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new TypeError("Client metadata document is too large");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
const CIMD_TIMEOUT_MS = 5000;

/**
 * Fetch transport for Client ID Metadata Documents on Cloudflare Workers.
 *
 * The CIMD plugin asks for resolve-once DNS pinning to stop a metadata URL
 * from reaching private networks. A Worker has no private network to reach:
 * its `fetch` leaves from Cloudflare's edge and cannot connect to loopback or
 * RFC 1918 addresses, so pinning is not needed here. This transport still
 * requires HTTPS, refuses IP-literal hosts, never follows redirects, and caps
 * the response's size and time.
 */
export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new TypeError("Client metadata must be served over HTTPS");
  }
  if (/^[\d.]+$/.test(url.hostname) || url.hostname.startsWith("[")) {
    throw new TypeError("Client metadata hosts must be domain names");
  }

  const response = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
  });
  if (response.status >= 300 && response.status < 400) {
    // Redirects are returned, not followed; the plugin rejects them.
    return new Response(null, { status: response.status });
  }

  const declared = Number(response.headers.get("content-length"));
  if (declared > CIMD_MAX_BYTES) {
    await response.body?.cancel();
    throw new TypeError("Client metadata document is too large");
  }
  const body = await readLimited(response, CIMD_MAX_BYTES);
  return new Response(body, {
    status: response.status,
    headers: response.headers,
  });
}
