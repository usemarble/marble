import { OpenAPIHono } from "@hono/zod-openapi";
import { createAuth } from "@marble/auth";
import { evlog } from "evlog/hono";
import { cors } from "hono/cors";
import { trimTrailingSlash } from "hono/trailing-slash";
import "./lib/logger";
import { aiChat } from "./handlers/ai-chat";
import { exportDownload } from "./handlers/export-download";
import { health } from "./handlers/health";
import { registrationAnalytics } from "./handlers/registration-analytics";
import { FRAMER_PLUGIN_PATTERN } from "./lib/constants";
import { createRequestContext } from "./lib/context";
import type { DbClient } from "./lib/db";
import { dbMiddleware } from "./lib/db";
import type { LogVariables } from "./lib/logger";
import { rpcHandler } from "./lib/rpc";
import { analytics } from "./middleware/analytics";
import { cache } from "./middleware/cache";
import { keyAuthorization } from "./middleware/key-authorization";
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
