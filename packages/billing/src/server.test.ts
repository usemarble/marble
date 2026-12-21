import { createRecordId } from "@marble/db/id";
import {
  subscription,
  user,
  workspace,
  workspaceLimitOverride,
} from "@marble/db/schema";
import { createTestDatabase, type TestDatabase } from "@marble/db/testing";
import { Redis } from "@upstash/redis";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PLAN_LIMITS } from "./plans";
import {
  clearWorkspaceLimits,
  findWorkspaceLimits,
  loadWorkspaceLimits,
} from "./server";

let testDb: TestDatabase;
// The Redis HTTP proxy from the root docker-compose.yml.
const redis = new Redis({
  url: "http://localhost:8079",
  token: "justusemarble",
});

beforeAll(async () => {
  testDb = await createTestDatabase();
});

afterAll(async () => {
  await testDb.close();
});

async function createWorkspace(createdAt = new Date()) {
  const id = createRecordId();
  await testDb.db
    .insert(workspace)
    .values({ id, name: "Limits", slug: `limits-${id}`, createdAt });
  return id;
}

async function subscribe(
  workspaceId: string,
  plan: "hobby" | "pro",
  period: { start: Date; end: Date },
  row: { status?: "active" | "canceled"; createdAt?: Date } = {}
) {
  const userId = createRecordId();
  await testDb.db.insert(user).values({
    id: userId,
    name: "Owner",
    email: `${userId}@staging.invalid`,
    emailVerified: true,
  });
  await testDb.db.insert(subscription).values({
    id: createRecordId(),
    userId,
    workspaceId,
    plan,
    status: row.status ?? "active",
    cancelAtPeriodEnd: false,
    createdAt: row.createdAt,
    currentPeriodStart: period.start,
    currentPeriodEnd: period.end,
    polarId: `polar-${createRecordId()}`,
  });
}

const DAY = 24 * 60 * 60 * 1000;

describe("loadWorkspaceLimits", () => {
  it("gives an unsubscribed workspace the free plan's limits", async () => {
    const workspaceId = await createWorkspace();

    const found = await loadWorkspaceLimits(testDb.db, workspaceId);

    expect(found.plan).toBe("free");
    expect(found.limits).toEqual(PLAN_LIMITS.free);
  });

  it("puts an override on top of the subscribed plan", async () => {
    const workspaceId = await createWorkspace();
    const now = new Date();
    const period = {
      start: new Date(now.getTime() - 5 * DAY),
      end: new Date(now.getTime() + 25 * DAY),
    };
    await subscribe(workspaceId, "pro", period);
    await testDb.db.insert(workspaceLimitOverride).values({
      workspaceId,
      maxApiRequests: 100_000,
      reason: "Doubled API requests for a returning customer",
    });

    const found = await loadWorkspaceLimits(testDb.db, workspaceId, now);

    expect(found.plan).toBe("pro");
    expect(found.limits).toEqual({
      ...PLAN_LIMITS.pro,
      maxApiRequests: 100_000,
    });
    expect(found.period).toEqual(period);
  });

  it("drops an override once it expires", async () => {
    const workspaceId = await createWorkspace();
    await testDb.db.insert(workspaceLimitOverride).values({
      workspaceId,
      maxMembers: 10,
      reason: "Trial of extra seats",
      expiresAt: new Date(Date.now() - DAY),
    });

    const found = await loadWorkspaceLimits(testDb.db, workspaceId);

    expect(found.limits).toEqual(PLAN_LIMITS.free);
  });

  it("keeps an older paid subscription a newer canceled one no longer covers", async () => {
    const workspaceId = await createWorkspace();
    const now = new Date();
    const period = {
      start: new Date(now.getTime() - 5 * DAY),
      end: new Date(now.getTime() + 25 * DAY),
    };
    await subscribe(workspaceId, "pro", period);
    await subscribe(workspaceId, "hobby", period, {
      status: "canceled",
      createdAt: new Date(now.getTime() + 1000),
    });

    const found = await loadWorkspaceLimits(testDb.db, workspaceId, now);

    expect(found.plan).toBe("pro");
  });

  it("refuses a negative limit", async () => {
    const workspaceId = await createWorkspace();

    await expect(
      testDb.db.insert(workspaceLimitOverride).values({
        workspaceId,
        maxAuthors: -1,
        reason: "typo",
      })
    ).rejects.toThrow();
  });
});

describe("findWorkspaceLimits", () => {
  it("serves the cached limits until the cache is cleared", async () => {
    const workspaceId = await createWorkspace();
    const deps = { db: testDb.db, redis };

    const first = await findWorkspaceLimits(deps, workspaceId);
    expect(first.limits.maxApiRequests).toBe(PLAN_LIMITS.free.maxApiRequests);

    await testDb.db.insert(workspaceLimitOverride).values({
      workspaceId,
      maxApiRequests: 20_000,
      reason: "Launch week",
    });
    // The row changed behind the cache, so the cached copy still answers,
    // with its dates restored from JSON.
    const cached = await findWorkspaceLimits(deps, workspaceId);
    expect(cached).toEqual(first);
    expect(cached.period.start).toBeInstanceOf(Date);

    await clearWorkspaceLimits(redis, workspaceId);
    const fresh = await findWorkspaceLimits(deps, workspaceId);
    expect(fresh.limits.maxApiRequests).toBe(20_000);

    await testDb.db
      .delete(workspaceLimitOverride)
      .where(eq(workspaceLimitOverride.workspaceId, workspaceId));
    await clearWorkspaceLimits(redis, workspaceId);
  });

  it("never caches a billing period past its end", async () => {
    const workspaceId = await createWorkspace();
    const now = new Date();
    await subscribe(workspaceId, "pro", {
      start: new Date(now.getTime() - 30 * DAY),
      end: new Date(now.getTime() + 10_000),
    });

    await findWorkspaceLimits({ db: testDb.db, redis }, workspaceId);

    const ttl = await redis.ttl(`limits:${workspaceId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(10);
    await clearWorkspaceLimits(redis, workspaceId);
  });

  it("caches a period ending within the second only until it ends", async () => {
    const workspaceId = await createWorkspace();
    const now = new Date();
    await subscribe(workspaceId, "pro", {
      start: new Date(now.getTime() - 30 * DAY),
      end: new Date(now.getTime() + 700),
    });

    // Record the write instead of reading the TTL back: Redis counts the
    // entry down on its own clock, which the test cannot hold still.
    const set = vi.fn().mockResolvedValue("OK");
    const cache = { get: vi.fn().mockResolvedValue(null), set, del: vi.fn() };

    // Hold the clock so a slow lookup cannot use up the 700 ms.
    vi.useFakeTimers({ toFake: ["Date"], now });
    try {
      await findWorkspaceLimits(
        { db: testDb.db, redis: cache as unknown as Redis },
        workspaceId
      );
    } finally {
      vi.useRealTimers();
    }

    expect(set).toHaveBeenCalledWith(
      `limits:${workspaceId}`,
      expect.anything(),
      {
        px: 700,
      }
    );
  });

  it("never caches an override past its expiry", async () => {
    const workspaceId = await createWorkspace();
    await testDb.db.insert(workspaceLimitOverride).values({
      workspaceId,
      maxApiRequests: 0,
      reason: "Paused for ten seconds",
      expiresAt: new Date(Date.now() + 10_000),
    });

    await findWorkspaceLimits({ db: testDb.db, redis }, workspaceId);

    const ttl = await redis.ttl(`limits:${workspaceId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(10);
    await clearWorkspaceLimits(redis, workspaceId);
  });

  it("falls back to the database when Redis is down", async () => {
    const workspaceId = await createWorkspace();
    const down = new Redis({ url: "http://localhost:1", token: "none" });

    const found = await findWorkspaceLimits(
      { db: testDb.db, redis: down },
      workspaceId
    );

    expect(found.plan).toBe("free");
  });
});
