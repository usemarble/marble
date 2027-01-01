export const prerender = false;

const CACHE_CONTROL =
  "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800";

const content = `# Marble

> Marble is an open-source headless CMS for writers and developers. It provides a hosted workspace for creating content, managing blog posts, authors, categories, tags, custom fields, and media, then serving that content to websites and apps through a REST API, TypeScript SDK, and remote MCP server.

Use this file as a compact guide to Marble's public product documentation and machine-readable integration surfaces. Do not treat it as an authorization document: API and MCP access require a scoped Marble API key created in a Marble workspace.

## Core Documentation

- [What is Marble](https://docs.marblecms.com/introduction): Product overview, core concepts, and who Marble is built for.
- [Set Up Your Workspace](https://docs.marblecms.com/quickstart): Sign up, create a workspace, explore the dashboard, and publish a first post.
- [What Is a Headless CMS?](https://docs.marblecms.com/concepts/headless-cms): Explains headless CMS concepts and where Marble fits.
- [Workspaces and Teams](https://docs.marblecms.com/concepts/workspaces): Workspace isolation, members, authors, roles, and API keys.
- [Content Model](https://docs.marblecms.com/concepts/content-model): How posts, authors, categories, tags, media, and custom fields relate.

## API and Machine-Readable Surfaces

- [Marble REST API Introduction](https://docs.marblecms.com/api/introduction): Base URL, API key authentication, scopes, response format, and errors.
- [API Authentication](https://docs.marblecms.com/api/quickstart): Create public or private API keys and make an authenticated request.
- [OpenAPI document](https://api.marblecms.com/openapi.json): Machine-readable OpenAPI 3.1 specification for the Marble REST API.
- [Root OpenAPI document](https://marblecms.com/openapi.json): Root-domain alias for the Marble OpenAPI document.
- [API catalog](https://marblecms.com/.well-known/api-catalog): RFC 9727 linkset for Marble's REST API and MCP server.
- [Integrations manifest](https://marblecms.com/.well-known/integrations.json): Owner-published integration surfaces and shared credential metadata.

## AI and Developer Tools

- [Marble MCP Server](https://docs.marblecms.com/tools/mcp): Connect Claude, Cursor, VS Code, Codex, and other MCP clients to a Marble workspace.
- [Marble in Claude's connector directory](https://claude.ai/directory/9d873dd7-df6a-4ea7-bba2-8b8f7d7b0f52): Add Marble to Claude and sign in with a Marble account.
- [Marble in ChatGPT's plugin directory](https://chatgpt.com/plugins/plugin_asdk_app_6b1de8e05794819194108aa408d3a2af): Add Marble to ChatGPT and sign in with a Marble account.
- [MCP for AI Agents](https://marblecms.com/mcp): Product overview, supported content operations, permissions, clients, and setup links for Marble's hosted MCP server.
- [MCP server card](https://marblecms.com/.well-known/mcp/server-card.json): Root-domain server card for the Marble remote MCP server.
- [Remote MCP endpoint](https://mcp.marblecms.com/mcp): Streamable HTTP MCP endpoint. Requires a Marble API key in a supported header.
- [Marble TypeScript SDK](https://docs.marblecms.com/tools/sdk): Official SDK with type safety, retries, pagination helpers, and framework-agnostic access.
- [Sending feedback](https://marblecms.com/feedback.md): How agents can report bugs, missing features, and unclear errors to the Marble team, with the user's agreement.

## Features

- [Marble Features](https://marblecms.com/features): Product overview of Marble's headless API, media library, webhooks, content intelligence, content model, framework integrations, and MCP server.
- [Marble's Editor](https://docs.marblecms.com/features/editor): Writing interface, embeds, metadata, and readability analysis.
- [Media and Image Hosting](https://docs.marblecms.com/features/media): Upload and serve images, video, audio, and documents through Marble's media library and CDN.
- [Custom Fields](https://docs.marblecms.com/features/custom-fields): Add structured workspace-specific metadata to posts.
- [Webhooks](https://docs.marblecms.com/features/webhooks): Revalidate static sites, automate workflows, verify signatures, and inspect deliveries.
- [Importing Content](https://docs.marblecms.com/features/import): Bring Markdown and MDX files into Marble as draft posts.
- [Exporting Content](https://docs.marblecms.com/features/export): Export workspace content and metadata as JSON archives.

## Product Guides and Comparisons

- [Headless CMS](https://marblecms.com/headless-cms): What Marble is, the editor-to-API workflow, what's included, and who it suits.
- [Next.js CMS](https://marblecms.com/nextjs-cms): Using Marble as the CMS for a Next.js blog, with SDK examples and webhook revalidation.
- [Astro CMS](https://marblecms.com/astro-cms): Using Marble as the CMS for an Astro blog through content collections.
- [Compare Marble](https://marblecms.com/compare): Comparisons of Marble with other content platforms.
- [Marble vs Ghost](https://marblecms.com/compare/ghost): When to choose Marble or Ghost, with sourced differences and migration notes.
- [Marble vs Sanity](https://marblecms.com/compare/sanity): When to choose Marble or Sanity, with sourced differences and migration notes.
- [Marble vs Contentful](https://marblecms.com/compare/contentful): Compare blog publishing, content models, API allowances, and migration from Contentful to Marble.
- [Marble vs Framer CMS](https://marblecms.com/compare/framer): Compare editing in Framer with writing in Marble and syncing posts to a Framer site.
- [Marble vs Contentlayer](https://marblecms.com/compare/contentlayer): Compare Contentlayer's files-in-Git approach with a hosted CMS, and move Markdown and MDX posts to Marble.

## Framework Integrations

- [Next.js Integration](https://docs.marblecms.com/integrations/nextjs): Use Marble with Next.js App Router and ISR.
- [Astro Integration](https://docs.marblecms.com/integrations/astro): Use Marble with Astro Content Collections and typed routes.
- [TanStack Start Integration](https://docs.marblecms.com/integrations/tanstack): Fetch Marble content in TanStack Start route loaders.
- [Framer Integration](https://docs.marblecms.com/integrations/framer): Sync Marble posts into Framer CMS collections.

## Optional

- [Pricing](https://marblecms.com/pricing): Marble plan information.
- [Blog](https://marblecms.com/blog): Product guides, integration walkthroughs, and release posts.
- [Changelog](https://marblecms.com/changelog): Product release history.
- [GitHub repository](https://github.com/usemarble/marble): Marble source code.
- [Community Discord](https://discord.marblecms.com): Community support and discussion.
`;

export function GET() {
  return new Response(content, {
    headers: {
      "Cache-Control": CACHE_CONTROL,
      "Content-Type": "text/markdown; charset=utf-8",
    },
  });
}
