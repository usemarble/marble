import { createRecordId } from "@marble/db/id";
import { apiKey, feedback, usageEvent, workspace } from "@marble/db/schema";
import { createTestDatabase, type TestDatabase } from "@marble/db/testing";
import type { ApiScope } from "@marble/utils/api-key-scopes";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { hashApiKey } from "@/lib/crypto";
import {
  buildDiscordPayload,
  FEEDBACK_HOURLY_LIMIT,
  redactSecrets,
} from "./feedback";

let testDb: TestDatabase;

vi.mock("@/lib/db", async () => {
  const { createMiddleware } = await import("hono/factory");
  return {
    dbMiddleware: createMiddleware(async (c, next) => {
      c.set("db", testDb.db);
      await next();
    }),
  };
});

const { default: app } = await import("../index");

beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.close();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const validReport = {
  message: "create_post returned a 500 when the slug had an emoji in it.",
  kind: "bug",
  impact: "blocked",
  toolName: "create_post",
};

async function fixture(extraEnv: Record<string, unknown> = {}) {
  const workspaceId = createRecordId();
  await testDb.db
    .insert(workspace)
    .values({ id: workspaceId, name: "Feedback", slug: workspaceId });

  const keys: Record<string, string> = {};
  for (const [name, type, scopes] of [
    ["public", "public", ["posts_read"]],
    ["private", "private", ["posts_read", "posts_write"]],
  ] satisfies [string, "public" | "private", ApiScope[]][]) {
    const key = createRecordId();
    keys[name] = key;
    await testDb.db.insert(apiKey).values({
      id: createRecordId(),
      workspaceId,
      name,
      key: await hashApiKey(key),
      preview: key.slice(0, 4),
      type,
      scopes,
    });
  }

  const deferred: Promise<unknown>[] = [];
  const env = {
    APP_URL: "http://localhost:3000",
    REDIS_URL: "http://localhost:8079",
    REDIS_TOKEN: "justusemarble",
    EVENT_QUEUE: { send: vi.fn(async () => undefined) },
    TASK_QUEUE: { send: vi.fn(async () => undefined) },
    ...extraEnv,
  };

  async function send(key: string, body: unknown) {
    const response = await app.request(
      "http://localhost/v1/feedback",
      {
        method: "POST",
        headers: {
          "cf-connecting-ip": workspaceId,
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
      env,
      {
        waitUntil: (work: Promise<unknown>) => {
          deferred.push(work);
        },
        passThroughOnException: vi.fn(),
        props: {},
      }
    );
    await Promise.all(deferred.splice(0));
    return response;
  }

  const rows = () =>
    testDb.db.query.feedback.findMany({
      where: eq(feedback.workspaceId, workspaceId),
    });

  return { workspaceId, keys, send, rows };
}

describe("POST /v1/feedback", () => {
  it("stores a report from a private key without counting it as API usage", async () => {
    const f = await fixture();
    const response = await f.send(f.keys.private, validReport);

    expect(response.status).toBe(201);
    const body = (await response.json()) as { id: string; received: boolean };
    expect(body.received).toBe(true);

    const [row] = await f.rows();
    expect(row).toMatchObject({
      id: body.id,
      kind: "bug",
      impact: "blocked",
      toolName: "create_post",
      source: "api",
      status: "new",
      userId: null,
    });

    const usage = await testDb.db.query.usageEvent.findMany({
      where: eq(usageEvent.workspaceId, f.workspaceId),
    });
    expect(usage).toHaveLength(0);
  });

  it("rejects public keys", async () => {
    const f = await fixture();
    const response = await f.send(f.keys.public, validReport);

    expect(response.status).toBe(403);
    expect(await f.rows()).toHaveLength(0);
  });

  it("rejects an unknown kind", async () => {
    const f = await fixture();
    const response = await f.send(f.keys.private, {
      ...validReport,
      kind: "rant",
    });

    expect(response.status).toBe(400);
  });

  it("redacts Marble keys and tokens before storing", async () => {
    const f = await fixture();
    await f.send(f.keys.private, {
      ...validReport,
      message: "Called create_post with msk_abc123DEF and it failed.",
      error: "Authorization: Bearer eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl",
      toolName: "/v1/posts?key=msk_leaked",
      source: "mcp",
    });

    const [row] = await f.rows();
    expect(row?.message).toBe(
      "Called create_post with [redacted] and it failed."
    );
    expect(row?.error).toBe("Authorization: [redacted]");
    expect(row?.toolName).toBe("/v1/posts?key=[redacted]");
    expect(row?.source).toBe("mcp");
  });

  it("limits each workspace per hour", async () => {
    const f = await fixture();
    await testDb.db.insert(feedback).values(
      Array.from({ length: FEEDBACK_HOURLY_LIMIT }, () => ({
        id: createRecordId(),
        workspaceId: f.workspaceId,
        source: "mcp" as const,
        kind: "idea" as const,
        message: "An earlier report.",
      }))
    );

    const response = await f.send(f.keys.private, validReport);
    expect(response.status).toBe(429);
    expect(await f.rows()).toHaveLength(FEEDBACK_HOURLY_LIMIT);
  });

  it("pings Discord without mentions when a webhook is set", async () => {
    const realFetch = globalThis.fetch;
    const discord = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(null, { status: 204 })
    );
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://discord.test/")
        ? discord(input, init)
        : realFetch(input, init)
    );

    const f = await fixture({
      FEEDBACK_DISCORD_WEBHOOK_URL: "https://discord.test/webhook",
    });
    const response = await f.send(f.keys.private, {
      ...validReport,
      message: "@everyone the slug field crashes on emoji input.",
    });

    expect(response.status).toBe(201);
    expect(discord).toHaveBeenCalledOnce();
    const init = discord.mock.calls[0]?.[1];
    const payload = JSON.parse(String(init?.body));
    expect(payload.allowed_mentions).toEqual({ parse: [] });
    expect(payload.embeds[0].description).toContain("the slug field crashes");
  });
});

describe("redactSecrets", () => {
  it("leaves ordinary text alone", () => {
    expect(redactSecrets("The tag slug was too long.")).toBe(
      "The tag slug was too long."
    );
  });

  it("redacts public and private keys", () => {
    expect(redactSecrets("mpk_123 and msk_456")).toBe(
      "[redacted] and [redacted]"
    );
  });
});

describe("buildDiscordPayload", () => {
  const report = {
    id: "report_1",
    workspaceId: "workspace_1",
    userId: "user_1",
    source: "mcp",
    kind: "bug",
    impact: "blocked",
    message: "create_post failed on an emoji slug.",
    task: "Publish the launch post",
    toolName: "create_post",
    error: "Marble API 500: ```boom```",
    clientName: "Claude Code",
    clientVersion: "2.1.0",
    serverVersion: "1.1.0",
  };
  const receivedAt = new Date("2026-12-14T14:00:00Z");

  it("puts every stored field in one embed", () => {
    const [embed] = buildDiscordPayload(report, receivedAt).embeds;
    const fields = Object.fromEntries(
      (embed?.fields ?? []).map((field) => [field.name, field.value])
    );

    expect(embed?.title).toBe("Agent feedback: Bug");
    expect(embed?.description).toBe(report.message);
    expect(embed?.timestamp).toBe("2026-12-14T14:00:00.000Z");
    expect(embed?.footer.text).toBe("report_1 · workspace workspace_1");
    expect(fields).toMatchObject({
      Task: "Publish the launch post",
      Tool: "`create_post`",
      Impact: "blocked",
      Source: "mcp",
      Client: "Claude Code 2.1.0",
      Server: "1.1.0",
      User: "user_1",
    });
    expect(fields.Error).not.toContain("```boom");
  });

  it("leaves out empty fields and labels people's feedback", () => {
    const [embed] = buildDiscordPayload(
      {
        ...report,
        source: "app",
        kind: "idea",
        impact: null,
        task: null,
        toolName: null,
        error: null,
        clientName: null,
        clientVersion: null,
        serverVersion: null,
      },
      receivedAt
    ).embeds;

    expect(embed?.title).toBe("User feedback: Idea");
    expect(embed?.fields.map((field) => field.name)).toEqual([
      "Source",
      "User",
    ]);
  });
});
