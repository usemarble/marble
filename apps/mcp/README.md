# Marble MCP

Remote Model Context Protocol server for Marble.

The Worker exposes Marble API operations as MCP tools for agents and editors
such as Cursor, Claude Code, Codex, and other MCP clients.

### Routes

- `GET /` - basic service metadata
- `GET /health` - health check
- `GET|POST /mcp` - MCP Streamable HTTP endpoint

### Local development

From the repository root:

```sh
pnpm --filter mcp dev
```

`cf dev --mode dev` starts the Worker locally through Vite at:

```txt
http://localhost:8788
```

It calls the local API Worker at `http://localhost:8787`, which is also the
OAuth authorization server, so run `pnpm api:dev` and `pnpm cms:dev` beside it
to test sign-in.

### Authentication

The server accepts two credentials.

**OAuth (recommended for people).** Add the server by URL and the client signs
in to Marble: the user picks a workspace and approves read access, and
optionally content changes. Requests without a credential get a `401` with a
`WWW-Authenticate` challenge that points at the protected-resource metadata:

```txt
GET /.well-known/oauth-protected-resource/mcp
```

The API Worker (Better Auth) is the authorization server. Access tokens are
JWTs bound to this MCP URL and to one workspace. The API checks the grant,
workspace membership and scopes on every call, so revoking a connection in
**Settings → Connections** takes effect immediately.

| Scope           | Access                                                       |
| --------------- | ------------------------------------------------------------ |
| `content:read`  | List, search and read posts (drafts too), authors, categories, tags, media and fields |
| `content:write` | Create, update and delete that content and upload media      |
| `offline_access`| Refresh the connection without signing in again              |

**API keys (scripts and CI).** Send a Marble API key in the standard header:

```txt
Authorization: <key>
```

The server also accepts these compatibility aliases for clients that need
custom headers:

```txt
Mcp-Marble-Api-Key: <key>
X-Marble-Api-Key: <key>
```

Either credential is forwarded to the Marble API as a bearer token.

### Client configuration

For clients that support remote Streamable HTTP MCP servers directly, use:

```txt
http://localhost:8788/mcp
```

With OAuth, that is all the configuration needed, for example:

```sh
claude mcp add --transport http marble-dev http://localhost:8788/mcp
codex mcp add marble-dev --url http://localhost:8788/mcp && codex mcp login marble-dev
```

For clients that require a local stdio command and an API key, use
`mcp-remote`:

```json
{
  "command": "npx",
  "args": [
    "mcp-remote",
    "http://localhost:8788/mcp",
    "--header",
    "Authorization: ${MCP_MARBLE_API_KEY}"
  ],
  "env": {
    "MCP_MARBLE_API_KEY": "<your-api-key>"
  }
}
```

### Tools

The server currently exposes tools for:

- Posts: list, search, get, create, update, delete
- Categories: list, get, create, update, delete
- Tags: list, get, create, update, delete
- Authors: list, get, create, update, delete
- Media: list, get, upload from URL, update, delete
- Fields: list, get, create, update, delete

Write operations need `content:write` or a private Marble API key.

### Verification

Typecheck the app:

```sh
pnpm --filter mcp exec tsc --noEmit
```

Deploy the Worker:

```sh
pnpm --filter mcp deploy
```
