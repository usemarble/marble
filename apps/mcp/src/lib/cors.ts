/**
 * CORS for the MCP endpoint, shared by the Hono middleware (which also answers
 * preflights and covers the 401 challenge) and the MCP handler. Browser-based
 * clients need to read `WWW-Authenticate` to discover sign-in, and to send the
 * custom API-key headers.
 */
export const MCP_CORS = {
  origin: "*",
  allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowHeaders: [
    "Content-Type",
    "Accept",
    "Authorization",
    "Mcp-Session-Id",
    "Mcp-Protocol-Version",
    "Last-Event-ID",
    "Mcp-Marble-Api-Key",
    "X-Marble-Api-Key",
  ],
  exposeHeaders: ["WWW-Authenticate", "Mcp-Session-Id"],
  maxAge: 86_400,
};

/** The same policy in the shape the MCP handler takes. */
export const MCP_HANDLER_CORS = {
  origin: MCP_CORS.origin,
  methods: MCP_CORS.allowMethods.join(", "),
  headers: MCP_CORS.allowHeaders.join(", "),
  exposeHeaders: MCP_CORS.exposeHeaders.join(", "),
  maxAge: MCP_CORS.maxAge,
};
