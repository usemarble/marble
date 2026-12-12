import {
  apiUrl,
  baseWorker,
  mcpResourceUrl,
  oauthIssuer,
  resolveMode,
  workerName,
} from "@marble/cf-config";
import { bindings, defineConfig } from "cf/config";

export default defineConfig((ctx) => {
  const mode = resolveMode(ctx.mode);

  return {
    worker: {
      ...baseWorker,
      name: workerName("marble-mcp", mode),
      ...(mode === "staging" && { domains: ["mcp-staging.marblecms.com"] }),
      env: {
        MODE: bindings.text(mode),
        // The Marble API the tools call, and the OAuth authorization server.
        MARBLE_API_URL: bindings.text(apiUrl(mode)),
        OAUTH_ISSUER: bindings.text(oauthIssuer(mode)),
        // The canonical MCP URL: the protected resource tokens are bound to.
        MCP_RESOURCE_URL: bindings.text(mcpResourceUrl(mode)),
      },
    },
  };
});
