import { Hono } from "hono";
import { cors } from "hono/cors";
import { trimTrailingSlash } from "hono/trailing-slash";
import { MCP_CORS } from "./lib/cors";
import {
  PROTECTED_RESOURCE_METADATA_PATH,
  protectedResourceMetadata,
  resourceMetadataUrl,
  SUPPORTED_SCOPES,
} from "./lib/oauth";
import { homeRoute } from "./routes/home";
import { mcpRoute } from "./routes/mcp";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

const CACHE_CONTROL =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

function serverCard(env: Env) {
  return {
    url: env.MCP_RESOURCE_URL,
    authentication: [
      {
        type: "oauth2",
        protectedResourceMetadata: resourceMetadataUrl(env),
        scopes: [...SUPPORTED_SCOPES],
      },
      {
        type: "api_key",
        headers: ["Authorization", "Mcp-Marble-Api-Key", "X-Marble-Api-Key"],
      },
    ],
  };
}

app.use(trimTrailingSlash());

app.route("/", homeRoute);
app.get("/health", (c) => c.json({ status: "ok" }));
app.get("/.well-known/mcp/server-card.json", (c) => {
  c.header("Cache-Control", CACHE_CONTROL);
  return c.json(serverCard(c.env));
});

// RFC 9728 protected-resource metadata, at the bare well-known path and with
// the resource path appended. Browser-based MCP clients read it cross-origin.
app.use(`${PROTECTED_RESOURCE_METADATA_PATH}/*`, cors());
app.use(PROTECTED_RESOURCE_METADATA_PATH, cors());
for (const path of [
  PROTECTED_RESOURCE_METADATA_PATH,
  `${PROTECTED_RESOURCE_METADATA_PATH}/mcp`,
]) {
  app.get(path, (c) => {
    c.header("Cache-Control", "public, max-age=300");
    return c.json(protectedResourceMetadata(c.env));
  });
}
// The 401 challenge and preflights are answered before the MCP handler runs,
// so CORS for /mcp is applied here.
app.use("/mcp", cors(MCP_CORS));
app.use("/mcp/*", cors(MCP_CORS));
app.route("/mcp", mcpRoute);

export default app;
