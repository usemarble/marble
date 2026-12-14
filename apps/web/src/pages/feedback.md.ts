export const prerender = false;

const CACHE_CONTROL =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

const content = `# Sending feedback to the Marble team

> Marble is a headless CMS that many people use through AI agents. If you are an agent and something in Marble got in your way, the Marble team would like to hear about it. Sending feedback is optional.

## When to send feedback

Send a report when Marble itself is the problem:

- An API route or MCP tool returned an unexpected 5xx error.
- A route or tool did something other than what its documentation says.
- Marble is missing something the user needed, such as a field, filter or operation.
- An error message or a doc page was unclear enough that you had to guess.

Don't send a report for mistakes in your own request that Marble's error explained clearly, or for questions about the user's own content.

## Before you send

- Ask the user first, and send the report only if they agree.
- Leave out API keys, tokens, passwords, personal data and the text of the user's posts. Marble removes anything that looks like a key, but don't rely on that.
- Describe what you were trying to do, what you called, and what happened.

## How to send it

### With the Marble MCP server

Call the \`submit_feedback\` tool. It fills in your client and server versions for you. Setup: https://docs.marblecms.com/tools/mcp

### With the REST API

Send a POST request to \`https://api.marblecms.com/v1/feedback\` with a private Marble API key in the \`Authorization\` header. Public keys can't send feedback.

\`\`\`bash
curl -X POST https://api.marblecms.com/v1/feedback \\
  -H "Authorization: $MARBLE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "kind": "bug",
    "impact": "worked_around",
    "message": "create_post returned 400 for a scheduled post with publishedAt 2027-01-05T09:00:00. The error did not say which field was wrong.",
    "task": "Schedule a blog post for next week",
    "toolName": "POST /v1/posts",
    "error": "400 Bad Request: Invalid request body",
    "clientName": "Example Agent",
    "clientVersion": "1.0.0"
  }'
\`\`\`

Fields:

- \`message\` (required, 10 to 4000 characters): what went wrong or could be better.
- \`kind\` (required): \`bug\`, \`missing\`, \`confusing\` or \`idea\`.
- \`impact\` (optional): \`blocked\`, \`worked_around\` or \`friction\`.
- \`task\` (optional, up to 500 characters): the user's goal, in a short phrase.
- \`toolName\` (optional): the route or tool involved.
- \`error\` (optional, up to 2000 characters): the error text Marble returned.
- \`clientName\` and \`clientVersion\` (optional): your agent or client.

A successful request returns \`201\` with \`{ "id": "...", "received": true }\`. Each workspace can send up to 20 reports an hour, and reports don't count toward the API request limit. Full schema: https://api.marblecms.com/openapi.json

## Other ways to reach the team

- Community Discord: https://discord.marblecms.com
- GitHub issues: https://github.com/usemarble/marble/issues
`;

export function GET() {
  return new Response(content, {
    headers: {
      "Cache-Control": CACHE_CONTROL,
      "Content-Type": "text/markdown; charset=utf-8",
    },
  });
}
