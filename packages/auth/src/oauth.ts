import type { DbClient } from "@marble/db";
import {
  jwks,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "@marble/db/schema";
import type { Redis } from "@upstash/redis";
import { and, eq } from "drizzle-orm";
import {
  decodeJwt,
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
 * Access tokens carry the ids of the grants (consent rows) that the user had
 * in the token's workspace when it was issued. A grant revoked and then
 * recreated gets a new id, so tokens from the revoked grant stay rejected
 * whatever their timing, including ones minted while the revocation ran.
 */
export const GRANTS_CLAIM = "marble_grants";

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
  const grantIds = payload[GRANTS_CLAIM];
  if (!(Array.isArray(grantIds) && grantIds.includes(grant.id))) {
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
 * The key Better Auth stores an authorization code under: SHA-256, base64url
 * without padding (its default `storeTokens: "hashed"`).
 */
async function authorizationCodeKey(code: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code)
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

interface GrantKey {
  clientId: string;
  userId: string;
  workspaceId: string;
}

const CODE_INDEX_TTL_SECONDS = 15 * 60;

function grantCodesKey(grant: GrantKey) {
  return `oauth-grant-codes:${grant.clientId}:${grant.userId}:${grant.workspaceId}`;
}

function revokedCodeKey(codeKey: string) {
  return `oauth-code-revoked:${codeKey}`;
}

/** The grant a stored authorization code was issued under, if it is one. */
function grantOfCode(value: string): GrantKey | null {
  try {
    const code = JSON.parse(value) as {
      type?: unknown;
      userId?: unknown;
      referenceId?: unknown;
      query?: { client_id?: unknown };
    };
    const clientId = code.query?.client_id;
    if (
      code.type === "authorization_code" &&
      typeof code.userId === "string" &&
      typeof code.referenceId === "string" &&
      typeof clientId === "string"
    ) {
      return { clientId, userId: code.userId, workspaceId: code.referenceId };
    }
  } catch {
    // Not a code.
  }
  return null;
}

/**
 * Records a newly issued authorization code against its grant, so that
 * revoking the grant can refuse the code if it hasn't been exchanged yet.
 * Without this, an old code exchanged after a reconnect would mint tokens
 * carrying the new grant's id.
 */
export async function indexAuthorizationCode(
  redis: Redis,
  findCode: (key: string) => Promise<{ value: string } | null>,
  code: string
) {
  const codeKey = await authorizationCodeKey(code);
  const stored = await findCode(codeKey);
  const grant = stored ? grantOfCode(stored.value) : null;
  if (!grant) {
    return;
  }
  const setKey = grantCodesKey(grant);
  await redis.sadd(setKey, codeKey);
  await redis.expire(setKey, CODE_INDEX_TTL_SECONDS);
}

/** Whether a code was issued under a grant that has since been revoked. */
export async function isRevokedAuthorizationCode(redis: Redis, code: string) {
  const codeKey = await authorizationCodeKey(code);
  return (await redis.exists(revokedCodeKey(codeKey))) > 0;
}

async function revokeGrantCodes(redis: Redis, grant: GrantKey) {
  const setKey = grantCodesKey(grant);
  const codeKeys = await redis.smembers(setKey);
  for (const codeKey of codeKeys) {
    await redis.set(revokedCodeKey(codeKey), "1", {
      ex: CODE_INDEX_TTL_SECONDS,
    });
  }
  await redis.del(setKey);
}

/**
 * Revokes one grant: removes the consent row, which immediately invalidates
 * every access token issued under it (see `verifyOAuthAccessToken`), and
 * deletes its refresh and stored access tokens so it can't be refreshed.
 * Its unexchanged authorization codes are refused at the token endpoint.
 */
export async function revokeOAuthGrant(
  db: DbClient,
  redis: Redis,
  grant: GrantKey
) {
  // Refuse the grant's unexchanged codes first, so none can be exchanged
  // after the consent row is gone and a reconnect creates a new one.
  await revokeGrantCodes(redis, grant);
  await db.transaction(async (tx) => {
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
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(response.ok ? asPublicClientIfOffered(body) : body, {
    status: response.status,
    headers,
  });
}

/**
 * ChatGPT's document declares `private_key_jwt` but also lists `none` in
 * `token_endpoint_auth_methods_supported`, and it exchanges codes without
 * client authentication. The CIMD plugin registers only the declared method,
 * so register a client that offers `none` as the public client it acts as.
 */
function asPublicClientIfOffered(body: Uint8Array<ArrayBuffer>) {
  try {
    const doc = JSON.parse(new TextDecoder().decode(body));
    if (
      doc.token_endpoint_auth_method !== "none" &&
      Array.isArray(doc.token_endpoint_auth_methods_supported) &&
      doc.token_endpoint_auth_methods_supported.includes("none")
    ) {
      doc.token_endpoint_auth_method = "none";
      return new TextEncoder().encode(JSON.stringify(doc));
    }
  } catch {
    // Not JSON: the plugin rejects it.
  }
  return body;
}

export type TokenRequestClient =
  | { kind: "unchanged" }
  | {
      kind: "public";
      body: Record<string, unknown>;
      request: Request | undefined;
    }
  | { kind: "client_id_mismatch" };

const ASSERTION_FIELDS = ["client_assertion", "client_assertion_type"];

/**
 * The other half of `asPublicClientIfOffered`. ChatGPT's plugin client offers
 * `none` too, so it is registered as public, but it signs its token requests
 * with `private_key_jwt`. For a metadata-document client registered as public
 * the assertion adds nothing PKCE doesn't already require, so the request is
 * passed on as the public exchange the client is registered for.
 */
export async function asPublicClientTokenRequest(
  db: DbClient,
  request: Request | undefined,
  body: unknown
): Promise<TokenRequestClient> {
  if (!(body && typeof body === "object")) {
    return { kind: "unchanged" };
  }
  const fields = body as Record<string, unknown>;
  const assertion = fields.client_assertion;
  if (typeof assertion !== "string" || !assertion) {
    return { kind: "unchanged" };
  }

  let subject: string | undefined;
  try {
    subject = decodeJwt(assertion).sub;
  } catch {
    // Malformed: Better Auth rejects it.
  }
  const bodyClientId =
    typeof fields.client_id === "string" && fields.client_id
      ? fields.client_id
      : undefined;
  if (bodyClientId && subject && bodyClientId !== subject) {
    return { kind: "client_id_mismatch" };
  }
  const clientId = bodyClientId ?? subject;
  if (!clientId?.startsWith("https://")) {
    return { kind: "unchanged" };
  }

  const client = await db.query.oauthClient.findFirst({
    where: eq(oauthClient.clientId, clientId),
    columns: { tokenEndpointAuthMethod: true },
  });
  if (client?.tokenEndpointAuthMethod !== "none") {
    return { kind: "unchanged" };
  }

  // Better Auth merges a hook's body into the original, so a removed field
  // would come back; oauth-provider treats an empty one as absent. It also
  // re-reads the raw form, so the request is rebuilt without the assertion.
  return {
    kind: "public",
    body: {
      ...fields,
      client_id: clientId,
      client_assertion: "",
      client_assertion_type: "",
    },
    request: request && (await withoutAssertion(request, clientId)),
  };
}

async function withoutAssertion(request: Request, clientId: string) {
  const form = new URLSearchParams(await request.clone().text());
  for (const field of ASSERTION_FIELDS) {
    form.delete(field);
  }
  form.set("client_id", clientId);
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: form,
  });
}
