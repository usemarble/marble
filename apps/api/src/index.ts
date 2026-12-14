import { OpenAPIHono } from "@hono/zod-openapi";
import { createAuth } from "@marble/auth";
import { evlog } from "evlog/hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { trimTrailingSlash } from "hono/trailing-slash";
import "./lib/logger";
import { aiChat } from "./handlers/ai-chat";
import { exportDownload } from "./handlers/export-download";
import { health } from "./handlers/health";
import { registrationAnalytics } from "./handlers/registration-analytics";
import { FRAMER_PLUGIN_PATTERN, ROUTES } from "./lib/constants";
import { createRequestContext } from "./lib/context";
import type { DbClient } from "./lib/db";
import { dbMiddleware } from "./lib/db";
import { restrictLegacyPostStatus } from "./lib/legacy-posts";
import type { LogVariables } from "./lib/logger";
import { rpcHandler } from "./lib/rpc";
import { analytics } from "./middleware/analytics";
import { authorization } from "./middleware/authorization";
import { cache } from "./middleware/cache";
import { keyAuthorization } from "./middleware/key-authorization";
import { legacyAnalytics } from "./middleware/legacy-analytics";
import { ratelimit } from "./middleware/ratelimit";
import { scopeAuthorization } from "./middleware/scope-authorization";
import authorsRoutes from "./routes/authors";
import categoriesRoutes from "./routes/categories";
import feedbackRoutes from "./routes/feedback";
import fieldsRoutes from "./routes/fields";
import mediaRoutes from "./routes/media";
import postsRoutes from "./routes/posts";
import { devReference } from "./routes/reference";
import tagsRoutes from "./routes/tags";
import type { ApiKeyApp, Env } from "./types/env";

interface AppEnv {
  Bindings: Env;
  Variables: { db: DbClient } & LogVariables;
}

const app = new OpenAPIHono<AppEnv>();

const OPENAPI_CACHE_CONTROL =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Marble API",
    version: "1.0.0",
    description:
      "A headless CMS API for managing and delivering content programmatically.",
  },
  servers: [{ url: "https://api.marblecms.com", description: "Production" }],
  security: [{ apiKey: [] }],
};

// One wide event per request, with the user attached where the session is read.
app.use("*", evlog());

// The dashboard's surfaces (auth, RPC and AI) use credentialed CORS for its own
// origin and run before the public API's middleware. x-csrf-token is the header
// oRPC's CSRF protection requires.
const dashboardCors = cors({
  origin: (_origin, c) => c.env.APP_URL,
  credentials: true,
  allowHeaders: ["Content-Type", "Authorization", "x-csrf-token"],
  allowMethods: ["GET", "POST", "OPTIONS"],
  maxAge: 7200,
});

// OAuth endpoints MCP clients call directly. They take no cookies, so any
// origin may call them (browser-based clients such as MCP Inspector).
const OAUTH_CLIENT_PATHS = new Set([
  "/api/auth/oauth2/token",
  "/api/auth/oauth2/register",
  "/api/auth/oauth2/revoke",
  "/api/auth/jwks",
]);
const oauthClientCors = cors({
  origin: "*",
  allowHeaders: ["Content-Type", "Authorization"],
  allowMethods: ["GET", "POST", "OPTIONS"],
  maxAge: 7200,
});

app.use("/api/auth/*", (c, next) =>
  OAUTH_CLIENT_PATHS.has(c.req.path)
    ? oauthClientCors(c, next)
    : dashboardCors(c, next)
);

// RFC 8414 discovery for the OAuth issuer (`<api>/api/auth`) lives at the
// origin's root with the issuer path appended. Better Auth answers it.
app.use("/.well-known/oauth-authorization-server/*", oauthClientCors);
app.get("/.well-known/oauth-authorization-server/*", dbMiddleware, (c) => {
  const auth = createAuth({ db: c.get("db"), env: c.env });
  return auth.handler(c.req.raw);
});

// This cookie-only route must answer before Better Auth's wildcard handler.
app.post("/api/auth/analytics/registration", registrationAnalytics);
app.use("/api/auth/*", dbMiddleware);
app.all("/api/auth/*", (c) => {
  const auth = createAuth({ db: c.get("db"), env: c.env });
  return auth.handler(c.req.raw);
});

app.use("/rpc/*", dashboardCors);
app.use("/rpc/*", dbMiddleware);
app.all("/rpc/*", async (c) => {
  const result = await rpcHandler.handle(c.req.raw, {
    prefix: "/rpc",
    context: await createRequestContext(c),
  });
  return result.matched ? result.response : c.notFound();
});

// The dashboard assistant. Credentialed CORS like /rpc; the AI SDK's chat
// transport only sends Content-Type, which dashboardCors already allows.
app.use("/ai/*", dashboardCors);
app.use("/ai/*", dbMiddleware);
app.post("/ai/chat", aiChat);

// The export-ready email's link: a one-off token, no session, so it sits
// outside /rpc and ahead of the public API's cache.
app.get("/exports/:id/download", dbMiddleware, exportDownload);

const LEGACY_DEPRECATION_HEADERS = {
  Deprecation: "@1792281600",
  Sunset: "Sun, 31 Jan 2027 00:00:00 GMT",
  Link: '<https://docs.marblecms.com/api/migrate-to-api-keys>; rel="deprecation"',
};

function isUnversionedWorkspaceRoute(path: string, workspaceId: string) {
  return ROUTES.some(
    (route) =>
      path === `/${workspaceId}/${route}` ||
      path.startsWith(`/${workspaceId}/${route}/`)
  );
}

app.use("/:first/:second/*", async (c, next) => {
  const path = c.req.path;
  const first = c.req.param("first");
  const second = c.req.param("second");
  const isLegacyRoute = path.startsWith("/v1/")
    ? !ROUTES.includes(second)
    : !ROUTES.includes(first) && isUnversionedWorkspaceRoute(path, first);

  await next();

  if (isLegacyRoute) {
    for (const [name, value] of Object.entries(LEGACY_DEPRECATION_HEADERS)) {
      c.header(name, value);
    }
    c.header(
      "Access-Control-Expose-Headers",
      Object.keys(LEGACY_DEPRECATION_HEADERS).join(", "),
      { append: true }
    );
  }
});

// Public API CORS remains permissive for content consumers.
app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) {
        return "*";
      }
      if (FRAMER_PLUGIN_PATTERN.test(origin)) {
        return origin;
      }
      return "*";
    },
    allowHeaders: ["Content-Type", "Authorization"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })
);

app.use("*", cache());
app.use(trimTrailingSlash());

// The dashboard router's OpenAPI reference, in development only.
app.use("/internal/*", devReference);

// Legacy Workspace ID Routes (/v1/:workspaceId/*)
// MUST be registered BEFORE apiKeyV1 to intercept workspace ID routes
// Using standard Hono since these are deprecated and don't need to be in the spec
const legacyV1 = new Hono<AppEnv>();
legacyV1.use("/:workspaceId/*", dbMiddleware);
legacyV1.use("/:workspaceId/*", ratelimit("workspace"));
legacyV1.use("/:workspaceId/*", authorization());
legacyV1.use("/:workspaceId/*", legacyAnalytics());

legacyV1.route("/:workspaceId/tags", tagsRoutes);
legacyV1.route("/:workspaceId/categories", categoriesRoutes);
legacyV1.route("/:workspaceId/posts", postsRoutes);
legacyV1.route("/:workspaceId/authors", authorsRoutes);
legacyV1.route("/:workspaceId/fields", fieldsRoutes);

// Mount legacy routes dispatcher - intercepts /v1/:workspaceId/* BEFORE apiKeyV1
app.use("/v1/:workspaceId/*", async (c, next) => {
  const path = c.req.path;
  const workspaceId = c.req.param("workspaceId");

  // Check if this is a legacy workspace route (workspaceId is not a known resource)
  if (!ROUTES.includes(workspaceId)) {
    // Rewrite path (strip /v1 prefix) for legacy router
    const newPath = path.replace("/v1", "");
    const newUrl = new URL(c.req.url);
    const restrictedStatus = restrictLegacyPostStatus(newUrl, workspaceId);

    if (restrictedStatus) {
      console.warn(
        JSON.stringify({
          event: "legacy_post_status_restricted",
          workspaceId,
          requestedStatus: restrictedStatus,
        })
      );
    }

    newUrl.pathname = newPath;
    const newRequest = new Request(newUrl.toString(), c.req.raw);
    return legacyV1.fetch(newRequest, c.env, c.executionCtx);
  }

  // If workspaceId is actually a resource name (posts, tags, etc.), skip this middleware
  // and let Hono continue to the next matching route (apiKeyV1)
  return next();
});

// API Key Routes (/v1/posts, /v1/tags, etc.)
// Using OpenAPIHono to properly merge specs
const apiKeyV1 = new OpenAPIHono<ApiKeyApp>();
apiKeyV1.use("*", dbMiddleware);
apiKeyV1.use("*", ratelimit("apiKey"));
apiKeyV1.use("*", keyAuthorization());
apiKeyV1.use("*", scopeAuthorization());
apiKeyV1.use("*", analytics());

// Mount routes with proper OpenAPIHono to enable spec merging
apiKeyV1.route("/posts", postsRoutes);
apiKeyV1.route("/categories", categoriesRoutes);
apiKeyV1.route("/tags", tagsRoutes);
apiKeyV1.route("/authors", authorsRoutes);
apiKeyV1.route("/media", mediaRoutes);
apiKeyV1.route("/fields", fieldsRoutes);
apiKeyV1.route("/feedback", feedbackRoutes);

// Mount apiKeyV1 under /v1 to automatically merge OpenAPI specs
app.route("/v1", apiKeyV1);

// Redirect non-versioned routes to v1
app.use("/:workspaceId/*", async (c, next) => {
  const path = c.req.path;
  const workspaceId = c.req.param("workspaceId");
  if (
    path.startsWith("/v1/") ||
    path === "/" ||
    path === "/status" ||
    path === "/health" ||
    path === "/openapi.json"
  ) {
    return next();
  }

  if (isUnversionedWorkspaceRoute(path, workspaceId)) {
    const url = new URL(c.req.url);
    url.pathname = `/v1${path}`;
    return Response.redirect(url.toString(), 308);
  }
  return next();
});

// Redirect non-versioned API routes to v1 (e.g., /posts -> /v1/posts)
app.use("/*", async (c, next) => {
  const path = c.req.path;
  const firstSegment = path.split("/").filter(Boolean)[0];

  if (firstSegment && ROUTES.includes(firstSegment)) {
    const url = new URL(c.req.url);
    url.pathname = `/v1${path}`;
    return Response.redirect(url.toString(), 308);
  }
  return next();
});

app.get("/", (c) => c.text("Hello from marble"));
app.get("/status", (c) => c.json({ status: "ok" }));
app.get("/health", ratelimit("health"), health);

app.use("/openapi.json", async (c, next) => {
  await next();

  if (c.res.status < 400) {
    c.header("Cache-Control", OPENAPI_CACHE_CONTROL);
  }
});

app.doc("/openapi.json", openApiDocument);

app.openAPIRegistry.registerComponent("securitySchemes", "apiKey", {
  type: "apiKey",
  in: "header",
  name: "Authorization",
  description: "Your Marble API key",
});

export default app;
