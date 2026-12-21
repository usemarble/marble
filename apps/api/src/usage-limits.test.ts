import { createRecordId } from "@marble/db/id";
import {
  apiKey,
  member,
  subscription,
  user,
  workspace,
} from "@marble/db/schema";
import { createTestDatabase, type TestDatabase } from "@marble/db/testing";
import type { sendUsageLimitEmail } from "@marble/email";
import { sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { hashApiKey } from "@/lib/crypto";

let testDb: TestDatabase;

const mocks = vi.hoisted(() => ({
  sendUsageLimitEmail: vi.fn<typeof sendUsageLimitEmail>(),
  resendSend: vi.fn(async () => ({ data: { id: "sent" }, error: null })),
}));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: mocks.resendSend };
  },
}));
vi.mock("@marble/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@marble/email")>();
  mocks.sendUsageLimitEmail = vi.fn(actual.sendUsageLimitEmail);
  return { ...actual, sendUsageLimitEmail: mocks.sendUsageLimitEmail };
});
vi.mock("@/lib/db", async () => {
  const { createMiddleware } = await import("hono/factory");
  return {
    dbMiddleware: createMiddleware(async (c, next) => {
      c.set("db", testDb.db);
      await next();
    }),
  };
});

const { default: app } = await import("./index");

beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(() => {
  vi.resetAllMocks();
});

const DAY = 24 * 60 * 60 * 1000;

async function fixture(
  plan: "free" | "hobby",
  used: number,
  { redis = true } = {}
) {
  const workspaceId = createRecordId();
  const userId = createRecordId();
  const email = `${userId}@test.invalid`;
  const key = createRecordId();
  await testDb.db
    .insert(workspace)
    .values({ id: workspaceId, name: "Usage", slug: workspaceId });
  await testDb.db
    .insert(user)
    .values({ id: userId, name: "Owner", email, emailVerified: true });
  await testDb.db
    .insert(member)
    .values({ organizationId: workspaceId, userId, role: "owner" });
  if (plan === "hobby") {
    await testDb.db.insert(subscription).values({
      id: createRecordId(),
      userId,
      workspaceId,
      plan,
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodStart: new Date(Date.now() - DAY),
      currentPeriodEnd: new Date(Date.now() + 29 * DAY),
      polarId: `polar-${createRecordId()}`,
    });
  }
  await testDb.db.insert(apiKey).values({
    id: createRecordId(),
    workspaceId,
    name: "public",
    key: await hashApiKey(key),
    preview: key.slice(0, 4),
    type: "public",
    scopes: ["posts_read"],
  });
  await testDb.db.execute(sql`
    INSERT INTO usage_event (id, type, "workspaceId", "createdAt")
    SELECT gen_random_uuid()::text, 'api_request', ${workspaceId}, now()
    FROM generate_series(1, ${used})
  `);

  const deferred: Promise<unknown>[] = [];
  const env = {
    APP_URL: "http://localhost:3000",
    REDIS_URL: "http://localhost:8079",
    // A rejected token fails every Redis call at once, like an outage.
    REDIS_TOKEN: redis ? "justusemarble" : "rejected",
    RESEND_API_KEY: "test-key",
    EVENT_QUEUE: { send: vi.fn(async () => undefined) },
    TASK_QUEUE: { send: vi.fn(async () => undefined) },
  };

  async function request(path = "/v1/posts") {
    const response = await app.request(
      `http://localhost${path}`,
      {
        headers: {
          "cf-connecting-ip": workspaceId,
          authorization: `Bearer ${key}`,
        },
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
    return response.status;
  }

  return { email, request };
}

describe("monthly API request limits", () => {
  it("keeps serving a Hobby workspace past its limit and says so once", async () => {
    const f = await fixture("hobby", 24_999);

    expect([await f.request(), await f.request()]).toEqual([200, 200]);
    expect(mocks.sendUsageLimitEmail).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        userEmail: [f.email],
        feature: "api",
        usageAmount: 25_000,
        limitAmount: 25_000,
        blockedAt: 27_500,
        canUpgrade: true,
      })
    );
  });

  it("pauses a Hobby workspace when its 10% grace runs out", async () => {
    const f = await fixture("hobby", 27_499);

    expect([await f.request(), await f.request()]).toEqual([200, 429]);
    expect(mocks.sendUsageLimitEmail).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        usageAmount: 27_500,
        limitAmount: 25_000,
        blockedAt: 27_500,
      })
    );
  });

  it("sends the paused email even when the request that crosses it fails", async () => {
    const f = await fixture("hobby", 27_499);

    expect([await f.request("/v1/posts/missing"), await f.request()]).toEqual([
      404, 429,
    ]);
    expect(mocks.sendUsageLimitEmail).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ usageAmount: 27_500, blockedAt: 27_500 })
    );
  });

  it("sends each email once a period when Redis is unavailable", async () => {
    // Failed requests aren't counted, so both of these cross the same line.
    const f = await fixture("hobby", 27_499, { redis: false });

    expect([
      await f.request("/v1/posts/missing"),
      await f.request("/v1/posts/missing"),
    ]).toEqual([404, 404]);
    expect(mocks.sendUsageLimitEmail).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ usageAmount: 27_500, blockedAt: 27_500 })
    );
  });

  it("tries the email again when Resend rejects it", async () => {
    const f = await fixture("hobby", 27_499, { redis: false });
    mocks.resendSend.mockResolvedValueOnce({
      data: null,
      error: { message: "Too many requests" },
    } as never);

    await f.request("/v1/posts/missing");
    await f.request("/v1/posts/missing");
    await f.request("/v1/posts/missing");

    expect(mocks.resendSend).toHaveBeenCalledTimes(2);
  });

  it("pauses a free workspace at its limit", async () => {
    const f = await fixture("free", 4999);

    expect([await f.request(), await f.request()]).toEqual([200, 429]);
    expect(mocks.sendUsageLimitEmail).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({
        usageAmount: 5000,
        limitAmount: 5000,
        blockedAt: 5000,
      })
    );
  });
});
