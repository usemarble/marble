import { createRemoteJWKSet, type JWTPayload, jwtVerify } from "jose";
import type { Env } from "@/types";

/**
 * The resource-server half of Marble's MCP OAuth (MAB-202). The API Worker is
 * the authorization server; this Worker publishes RFC 9728 protected-resource
 * metadata and answers unauthenticated requests with a `WWW-Authenticate`
 * challenge so MCP clients can discover it and sign in.
 *
 * Verifying a token here is a fast first check that lets clients refresh or
 * re-authorize at the HTTP layer. The API Worker verifies every request again,
 * including revocation, workspace membership and scopes.
 */

export const SUPPORTED_SCOPES = ["content:read", "content:write"] as const;

export const PROTECTED_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource";

const JWT_SHAPE = /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/;

/**
 * Marble API keys (`mpk_`/`msk_`) never look like a JWT, so a JWT-shaped
 * bearer value is treated as an OAuth access token and never as an API key.
 */
export function isOAuthAccessToken(credential: string) {
  return JWT_SHAPE.test(credential);
}

/** RFC 9728 §3.1: the well-known path with the resource's path appended. */
export function resourceMetadataUrl(env: Env) {
  const resource = new URL(env.MCP_RESOURCE_URL);
  return `${resource.origin}${PROTECTED_RESOURCE_METADATA_PATH}${resource.pathname.replace(/\/$/, "")}`;
}

export function protectedResourceMetadata(env: Env) {
  return {
    resource: env.MCP_RESOURCE_URL,
    authorization_servers: [env.OAUTH_ISSUER],
    scopes_supported: [...SUPPORTED_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Marble CMS",
    resource_documentation: "https://docs.marblecms.com/tools/mcp",
  };
}

/**
 * The 401 an MCP client turns into an OAuth sign-in. Without a token it only
 * points at the metadata; with a rejected token it adds `invalid_token` so the
 * client refreshes or re-authorizes instead of retrying.
 */
export function unauthorizedResponse(
  env: Env,
  options: { invalidToken?: boolean; message: string }
) {
  const params = [
    `resource_metadata="${resourceMetadataUrl(env)}"`,
    `scope="${SUPPORTED_SCOPES.join(" ")}"`,
  ];
  if (options.invalidToken) {
    params.unshift('error="invalid_token"');
  }

  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: { code: -32_001, message: options.message },
      id: null,
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "WWW-Authenticate": `Bearer ${params.join(", ")}`,
      },
    }
  );
}

const jwksByIssuer = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function jwksFor(issuer: string) {
  let jwks = jwksByIssuer.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/jwks`));
    jwksByIssuer.set(issuer, jwks);
  }
  return jwks;
}

/**
 * Checks signature, issuer, audience (this MCP resource) and expiry. Returns
 * null for any failure: the caller answers with an `invalid_token` challenge.
 */
export async function verifyAccessToken(
  env: Env,
  token: string
): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(token, jwksFor(env.OAUTH_ISSUER), {
      issuer: env.OAUTH_ISSUER,
      audience: env.MCP_RESOURCE_URL,
      typ: "at+jwt",
      requiredClaims: ["sub", "azp", "exp"],
    });
    return payload;
  } catch {
    return null;
  }
}
