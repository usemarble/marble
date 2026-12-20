import { createRecordId } from "@marble/db/id";
import { member, oauthConsent, workspace } from "@marble/db/schema";
import { createTestDatabase, type TestDatabase } from "@marble/db/testing";
import { Redis } from "@upstash/redis";
import { eq } from "drizzle-orm";
import { decodeJwt, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "./index";
import {
  fetchClientMetadataResource,
  GRANTS_CLAIM,
  looksLikeJwt,
  revokeOAuthGrant,
  verifyOAuthAccessToken,
  WORKSPACE_CLAIM,
} from "./oauth";
import { testEnv } from "./test-env";

describe("looksLikeJwt", () => {
  it("tells access tokens from Marble API keys", () => {
    expect(looksLikeJwt("eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxIn0.c2ln")).toBe(
      true
    );
    expect(looksLikeJwt("msk_0123456789abcdef")).toBe(false);
    expect(looksLikeJwt("mpk_0123456789abcdef")).toBe(false);
    expect(looksLikeJwt("eyJ.only-two")).toBe(false);
  });
});

describe("fetchClientMetadataResource", () => {
  it("refuses plain HTTP and IP-literal hosts before fetching", async () => {
    await expect(
      fetchClientMetadataResource("http://client.example/metadata.json")
    ).rejects.toThrow("HTTPS");
    await expect(
      fetchClientMetadataResource("https://169.254.169.254/latest")
    ).rejects.toThrow("domain names");
    await expect(
      fetchClientMetadataResource("https://[::1]/metadata.json")
    ).rejects.toThrow("domain names");
  });
});

// The full authorization-code flow against Postgres and the Redis proxy from
// the root docker-compose.yml, as an MCP client and the consent page drive it.
const env = testEnv({
  REDIS_URL: "http://localhost:8079",
  REDIS_TOKEN: "justusemarble",
  OAUTH_DYNAMIC_REGISTRATION: "on",
});
const AUTH = `${env.BETTER_AUTH_URL}/api/auth`;
const REDIRECT_URI = "http://127.0.0.1:33418/callback";

let testDb: TestDatabase;
let redis: Redis;
let auth: ReturnType<typeof createAuth>;

beforeAll(async () => {
  testDb = await createTestDatabase();
  redis = new Redis({ url: env.REDIS_URL, token: env.REDIS_TOKEN });
  auth = createAuth({ db: testDb.db, env });
});

afterAll(async () => {
  await testDb.close();
});

async function signUp(label: string) {
  const email = `${label}-${createRecordId()}@staging.invalid`;
  const { headers, response } = await auth.api.signUpEmail({
    body: { name: label, email, password: "correct-horse-battery" },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  // OAuth is only for verified users; the internal adapter also refreshes the
  // session Better Auth keeps in Redis.
  const { internalAdapter } = await auth.$context;
  await internalAdapter.updateUser(response.user.id, { emailVerified: true });
  const found = await testDb.db.query.member.findFirst({
    where: eq(member.userId, response.user.id),
  });
  if (!found) {
    throw new Error("sign-up did not create a workspace");
  }
  return {
    id: response.user.id,
    email,
    cookie,
    workspaceId: found.organizationId,
  };
}

function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set("origin", env.APP_URL);
  if (init.cookie) {
    headers.set("cookie", init.cookie);
  }
  return auth.handler(new Request(`${AUTH}${path}`, { ...init, headers }));
}

function postJson(path: string, cookie: string, body: unknown) {
  return call(path, {
    method: "POST",
    cookie,
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
}

/** Assertions for helpers: a failure throws and fails the calling test. */
function check(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function pkce() {
  const verifier = `${createRecordId()}${createRecordId()}${createRecordId()}`;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return { verifier, challenge };
}

async function registerClient() {
  const response = await call("/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  check(
    response.status < 300,
    `client registration failed: ${response.status}`
  );
  const body = (await response.json()) as { client_id: string };
  return body.client_id;
}

type ConnectOptions = Parameters<typeof authorizeCode>[0];

/** Runs authorize → workspace + consent page → token, like a real client. */
async function connect(options: ConnectOptions) {
  const { code, verifier } = await authorizeCode(options);
  const token = await exchangeCode(options.clientId, code, verifier);
  check(token.status === 200, `token exchange returned ${token.status}`);
  return (await token.json()) as {
    access_token: string;
    refresh_token?: string;
    scope: string;
  };
}

/** Runs authorize → workspace + consent page and returns the code. */
async function authorizeCode(options: {
  user: Awaited<ReturnType<typeof signUp>>;
  clientId: string;
  workspaceId: string;
  scope: string;
  acceptScope?: string;
  /** The workspace the consent page showed, if not the active one. */
  shownWorkspaceId?: string;
}) {
  const { user, clientId, workspaceId, scope } = options;
  const shownWorkspaceId = options.shownWorkspaceId ?? workspaceId;
  const { verifier, challenge } = await pkce();
  const authorizeUrl = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope,
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });

  // 1. The client sends the browser to /authorize, which asks for a workspace.
  const authorize = await call(`/oauth2/authorize?${authorizeUrl}`, {
    cookie: user.cookie,
  });
  check(authorize.status === 302, `authorize returned ${authorize.status}`);
  const pickerUrl = new URL(authorize.headers.get("location") ?? "");
  check(
    `${pickerUrl.origin}${pickerUrl.pathname}` ===
      `${env.APP_URL}/oauth/consent`,
    `authorize redirected to ${pickerUrl}`
  );

  // 2. The consent page makes the chosen workspace active and continues.
  await auth.api.setActiveOrganization({
    headers: new Headers({ cookie: user.cookie }),
    body: { organizationId: workspaceId },
  });
  const accepted = options.acceptScope ?? scope;
  const continued = await postJson("/oauth2/continue", user.cookie, {
    postLogin: true,
    oauth_query: pickerUrl.search.slice(1),
    scope: accepted,
    workspaceId: shownWorkspaceId,
  });
  const { url: consentUrl } = (await continued.json()) as { url: string };
  let callbackUrl = consentUrl;
  const consentPage = new URL(consentUrl);
  if (consentPage.pathname === "/oauth/consent") {
    // 3. It then records consent for the scopes the user left checked.
    const consented = await postJson("/oauth2/consent", user.cookie, {
      accept: true,
      scope: accepted,
      oauth_query: consentPage.search.slice(1),
      workspaceId: shownWorkspaceId,
    });
    ({ url: callbackUrl } = (await consented.json()) as { url: string });
  }
  const callback = new URL(callbackUrl);
  check(callback.searchParams.get("state") === "state-1", "state was lost");
  check(callback.searchParams.get("iss") === AUTH, "iss is missing");
  const code = callback.searchParams.get("code");
  check(code, "no authorization code");
  return { code, verifier };
}

/** 4. The client exchanges the code. */
function exchangeCode(clientId: string, code: string, verifier: string) {
  return call("/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
}

const verify = (token: string) =>
  verifyOAuthAccessToken({
    db: testDb.db,
    redis,
    token,
    issuer: AUTH,
    audience: env.MCP_RESOURCE_URL,
  });

async function refresh(clientId: string, refreshToken: string) {
  return call("/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    }),
  });
}

describe("MCP OAuth", () => {
  it("publishes RFC 8414 metadata that MCP clients can use", async () => {
    const response = await auth.handler(
      new Request(
        `${env.BETTER_AUTH_URL}/.well-known/oauth-authorization-server/api/auth`
      )
    );
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      issuer: AUTH,
      authorization_endpoint: `${AUTH}/oauth2/authorize`,
      token_endpoint: `${AUTH}/oauth2/token`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
    expect(metadata.scopes_supported).toEqual(
      expect.arrayContaining([
        "content:read",
        "content:write",
        "offline_access",
      ])
    );
    expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
  });

  it("issues a workspace-bound JWT for the MCP resource", async () => {
    const user = await signUp("connect");
    const clientId = await registerClient();
    const tokens = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read content:write offline_access",
      acceptScope: "content:read offline_access",
    });

    expect(looksLikeJwt(tokens.access_token)).toBe(true);
    expect(tokens.refresh_token).toBeTruthy();
    const result = await verify(tokens.access_token);
    expect(result).toMatchObject({
      ok: true,
      actor: {
        userId: user.id,
        workspaceId: user.workspaceId,
        clientId,
        role: "owner",
      },
    });
    // The user unchecked write access, so the token can't have it.
    expect(result.ok && result.actor.scopes).not.toContain("content:write");

    const [, payload] = tokens.access_token.split(".");
    const claims = JSON.parse(
      atob((payload ?? "").replace(/-/g, "+").replace(/_/g, "/"))
    );
    expect(claims[WORKSPACE_CLAIM]).toBe(user.workspaceId);
    expect(claims.aud).toBe(env.MCP_RESOURCE_URL);
  });

  it("rejects a token for another audience or issuer", async () => {
    const user = await signUp("audience");
    const clientId = await registerClient();
    const { access_token } = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read",
    });

    const wrongAudience = await verifyOAuthAccessToken({
      db: testDb.db,
      redis,
      token: access_token,
      issuer: AUTH,
      audience: "https://other.example/mcp",
    });
    expect(wrongAudience.ok).toBe(false);
    const wrongIssuer = await verifyOAuthAccessToken({
      db: testDb.db,
      redis,
      token: access_token,
      issuer: "https://evil.example/api/auth",
      audience: env.MCP_RESOURCE_URL,
    });
    expect(wrongIssuer.ok).toBe(false);
  });

  it("stops working after revocation, and a reconnect doesn't revive it", async () => {
    const user = await signUp("revoke");
    const clientId = await registerClient();
    const first = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read offline_access",
    });
    expect((await verify(first.access_token)).ok).toBe(true);

    // Revoke and reconnect straight away, so the new grant is likely created
    // in the same second as the revocation.
    await revokeOAuthGrant(testDb.db, redis, {
      clientId,
      userId: user.id,
      workspaceId: user.workspaceId,
    });
    const second = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read offline_access",
    });
    // The new token names the new grant, not the revoked one, so the old
    // token fails however close together the two were issued.
    const grant = await testDb.db.query.oauthConsent.findFirst({
      where: eq(oauthConsent.clientId, clientId),
    });
    const oldGrants = decodeJwt(first.access_token)[GRANTS_CLAIM];
    const newGrants = decodeJwt(second.access_token)[GRANTS_CLAIM];
    expect(newGrants).toEqual([grant?.id]);
    expect(oldGrants).not.toContain(grant?.id);

    // The new token works at once; the old one and its refresh token don't.
    expect((await verify(second.access_token)).ok).toBe(true);
    expect(await verify(first.access_token)).toMatchObject({ ok: false });
    expect(
      (await refresh(clientId, first.refresh_token ?? "")).status
    ).toBeGreaterThanOrEqual(400);

    const refreshed = await refresh(clientId, second.refresh_token ?? "");
    expect(refreshed.status).toBe(200);
    const { access_token } = (await refreshed.json()) as {
      access_token: string;
    };
    expect((await verify(access_token)).ok).toBe(true);
  });

  it("refuses a code issued before revocation, even after a reconnect", async () => {
    const user = await signUp("stale-code");
    const clientId = await registerClient();
    const options = {
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read",
    };
    // A code is issued, then the grant is revoked and the app reconnects
    // before the old code is exchanged.
    const stale = await authorizeCode(options);
    await revokeOAuthGrant(testDb.db, redis, {
      clientId,
      userId: user.id,
      workspaceId: user.workspaceId,
    });
    const fresh = await connect(options);

    const late = await exchangeCode(clientId, stale.code, stale.verifier);
    expect(late.status).toBeGreaterThanOrEqual(400);
    expect((await verify(fresh.access_token)).ok).toBe(true);
  });

  it("omits refresh access when Stay connected is turned off", async () => {
    const user = await signUp("no-refresh");
    const clientId = await registerClient();
    const tokens = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read content:write offline_access",
      acceptScope: "content:read content:write",
    });
    expect(tokens.refresh_token).toBeUndefined();
    const result = await verify(tokens.access_token);
    expect(result.ok && result.actor.scopes).toEqual([
      "content:read",
      "content:write",
    ]);
  });

  it("narrows an existing grant when the user unchecks write access", async () => {
    const user = await signUp("narrow");
    const clientId = await registerClient();
    const scope = "content:read content:write offline_access";
    const full = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope,
    });
    const fullResult = await verify(full.access_token);
    expect(fullResult.ok && fullResult.actor.scopes).toContain("content:write");

    // Same app and workspace again: consent is asked again, not skipped.
    const reduced = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope,
      acceptScope: "content:read offline_access",
    });
    const reducedResult = await verify(reduced.access_token);
    expect(reducedResult.ok && reducedResult.actor.scopes).not.toContain(
      "content:write"
    );
    // The earlier write token is no longer within the grant.
    expect((await verify(full.access_token)).ok).toBe(false);
  });

  it("refuses to authorize a user who hasn't verified their email", async () => {
    const user = await signUp("unverified");
    const { internalAdapter } = await auth.$context;
    await internalAdapter.updateUser(user.id, { emailVerified: false });
    const clientId = await registerClient();

    await expect(
      connect({
        user,
        clientId,
        workspaceId: user.workspaceId,
        scope: "content:read",
      })
    ).rejects.toThrow();
  });

  it("refuses a workspace the user doesn't belong to", async () => {
    const user = await signUp("member");
    const stranger = await signUp("stranger");
    const clientId = await registerClient();

    await expect(
      connect({
        user,
        clientId,
        workspaceId: stranger.workspaceId,
        scope: "content:read",
      })
    ).rejects.toThrow();
  });

  it("stops a token when its user leaves the workspace", async () => {
    const owner = await signUp("owner");
    const teammate = await signUp("teammate");
    await testDb.db.insert(member).values({
      id: createRecordId(),
      organizationId: owner.workspaceId,
      userId: teammate.id,
      role: "member",
    });
    const clientId = await registerClient();
    const { access_token } = await connect({
      user: teammate,
      clientId,
      workspaceId: owner.workspaceId,
      scope: "content:read",
    });
    expect((await verify(access_token)).ok).toBe(true);

    await auth.api.removeMember({
      headers: new Headers({ cookie: owner.cookie }),
      body: {
        memberIdOrEmail: teammate.email,
        organizationId: owner.workspaceId,
      },
    });
    expect(await verify(access_token)).toMatchObject({ ok: false });
  });

  it("keeps grants for separate workspaces apart", async () => {
    const user = await signUp("two-workspaces");
    const [second] = await testDb.db
      .insert(workspace)
      .values({
        id: createRecordId(),
        name: "Second",
        slug: `second-${createRecordId()}`,
        timezone: "UTC",
      })
      .returning();
    if (!second) {
      throw new Error("could not create the second workspace");
    }
    await testDb.db.insert(member).values({
      id: createRecordId(),
      organizationId: second.id,
      userId: user.id,
      role: "owner",
    });
    const clientId = await registerClient();
    const a = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read offline_access",
    });
    const b = await connect({
      user,
      clientId,
      workspaceId: second.id,
      scope: "content:read offline_access",
    });

    await revokeOAuthGrant(testDb.db, redis, {
      clientId,
      userId: user.id,
      workspaceId: user.workspaceId,
    });
    expect((await verify(a.access_token)).ok).toBe(false);
    expect(await verify(b.access_token)).toMatchObject({
      ok: true,
      actor: { workspaceId: second.id },
    });

    // The app retrying the revoked workspace's refresh token fails without
    // cutting off its connection to the other workspace.
    expect(
      (await refresh(clientId, a.refresh_token ?? "")).status
    ).toBeGreaterThanOrEqual(400);
    expect((await refresh(clientId, b.refresh_token ?? "")).status).toBe(200);

    // If the active workspace changes after the page loaded (another tab),
    // the page's choice no longer matches and nothing is granted.
    await expect(
      connect({
        user,
        clientId,
        workspaceId: second.id,
        shownWorkspaceId: user.workspaceId,
        scope: "content:read",
      })
    ).rejects.toThrow();
  });
});

describe("metadata-document clients that offer none and private_key_jwt", () => {
  // Shaped like ChatGPT's client.json documents. Its OpenAI dashboard client
  // exchanges codes without client authentication; its plugin client signs
  // them with private_key_jwt.
  const JWKS_URI = "https://client.example/jwks.json";
  const ASSERTION_TYPE =
    "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
  const served = new Map<string, unknown>();
  let restoreFetch: () => void;

  beforeAll(async () => {
    // A real key the test assertions are not signed with.
    const { publicKey } = await generateKeyPair("RS256", { extractable: true });
    served.set(JWKS_URI, {
      keys: [{ ...(await exportJWK(publicKey)), kid: "test", alg: "RS256" }],
    });
    const realFetch = globalThis.fetch;
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) => {
        const document = served.get(
          input instanceof Request ? input.url : String(input)
        );
        return document
          ? Promise.resolve(Response.json(document))
          : realFetch(input, init);
      });
    restoreFetch = () => spy.mockRestore();
  });

  afterAll(() => restoreFetch());

  function newClient(authMethods = ["none", "private_key_jwt"]) {
    const clientId = `https://client.example/${createRecordId()}/client.json`;
    served.set(clientId, {
      client_id: clientId,
      client_name: "Private key client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: authMethods,
      token_endpoint_auth_signing_alg: "RS256",
      jwks_uri: JWKS_URI,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
    return clientId;
  }

  /** Not signed by any real key: only a public client gets past it. */
  function clientAssertion(subject: string) {
    const encode = (part: object) =>
      btoa(JSON.stringify(part))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    const now = Math.floor(Date.now() / 1000);
    return [
      encode({ alg: "RS256", typ: "JWT", kid: "test" }),
      encode({
        iss: subject,
        sub: subject,
        aud: `${AUTH}/oauth2/token`,
        iat: now,
        exp: now + 300,
        jti: createRecordId(),
      }),
      "c2ln",
    ].join(".");
  }

  function token(params: Record<string, string>) {
    return call("/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
    });
  }

  async function signedCodeExchange(clientId: string, assertion: string) {
    const user = await signUp("cimd-jwt");
    const { code, verifier } = await authorizeCode({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read offline_access",
    });
    return {
      user,
      params: {
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
        client_assertion_type: ASSERTION_TYPE,
        client_assertion: assertion,
      },
    };
  }

  it("connects the dashboard style, which sends no client assertion", async () => {
    const clientId = newClient();
    const user = await signUp("cimd-none");
    const tokens = await connect({
      user,
      clientId,
      workspaceId: user.workspaceId,
      scope: "content:read offline_access",
    });

    expect(tokens.scope).toBe("content:read offline_access");
    expect(await verify(tokens.access_token)).toMatchObject({
      ok: true,
      actor: { clientId, workspaceId: user.workspaceId },
    });
  });

  it("connects and refreshes the plugin style, which signs with private_key_jwt", async () => {
    const clientId = newClient();
    const { user, params } = await signedCodeExchange(
      clientId,
      clientAssertion(clientId)
    );

    const exchanged = await token({ ...params, client_id: clientId });
    expect(exchanged.status).toBe(200);
    const tokens = (await exchanged.json()) as {
      access_token: string;
      refresh_token: string;
    };
    expect(await verify(tokens.access_token)).toMatchObject({
      ok: true,
      actor: { clientId, workspaceId: user.workspaceId },
    });

    const refreshed = await token({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      client_assertion_type: ASSERTION_TYPE,
      client_assertion: clientAssertion(clientId),
    });
    expect(refreshed.status).toBe(200);
  });

  it("takes client_id from the assertion when the body has none", async () => {
    const clientId = newClient();
    const { user, params } = await signedCodeExchange(
      clientId,
      clientAssertion(clientId)
    );

    const exchanged = await token(params);
    expect(exchanged.status).toBe(200);
    const tokens = (await exchanged.json()) as { access_token: string };
    expect(await verify(tokens.access_token)).toMatchObject({
      ok: true,
      actor: { clientId, workspaceId: user.workspaceId },
    });
  });

  it("refuses a client_id that differs from the assertion's subject", async () => {
    const clientId = newClient();
    const { params } = await signedCodeExchange(
      clientId,
      clientAssertion(newClient())
    );

    const exchanged = await token({ ...params, client_id: clientId });
    expect(exchanged.status).toBe(400);
    expect(await exchanged.json()).toMatchObject({
      error: "invalid_client",
      error_description: "client_id does not match the client assertion.",
    });
  });

  it("still verifies the assertion of a client that only offers private_key_jwt", async () => {
    const clientId = newClient(["private_key_jwt"]);
    const { params } = await signedCodeExchange(
      clientId,
      clientAssertion(clientId)
    );

    const exchanged = await token({ ...params, client_id: clientId });
    expect(exchanged.status).toBe(401);
    expect(await exchanged.json()).toMatchObject({
      error: "invalid_client",
      error_description: "client assertion signature verification failed",
    });
  });
});
