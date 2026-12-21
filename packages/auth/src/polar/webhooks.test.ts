import { createHmac } from "node:crypto";
import { clearWorkspaceLimits } from "@marble/billing/server";
import type { DbClient } from "@marble/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "../index";
import { testEnv } from "../test-env";

vi.mock("@marble/billing/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@marble/billing/server")>()),
  clearWorkspaceLimits: vi.fn().mockResolvedValue(undefined),
}));

const secret = `whsec_${Buffer.from("test-signing-key-for-polar-webhooks").toString("base64")}`;
const eventTimestamp = "2026-10-04T13:16:51.000Z";
const event = {
  timestamp: eventTimestamp,
  api_version: "2026-10",
  data: {
    id: "subscription-test",
    metadata: { referenceId: "workspace-test" },
    customer: { external_id: "user-test" },
    product: { name: "Pro" },
    status: "active",
    current_period_start: "2026-10-04T00:00:00Z",
    current_period_end: "2026-11-04T00:00:00Z",
    cancel_at_period_end: false,
    recurring_interval: "month",
    started_at: "2026-10-04T00:00:00Z",
    product_id: "product-test",
    amount: 2000,
    currency: "usd",
    discount_id: null,
  },
};

function signedRequest(
  scheme: "standard" | "legacy",
  {
    tamper = false,
    type = "subscription.created",
  }: {
    tamper?: boolean;
    type?: "subscription.created" | "subscription.updated";
  } = {}
) {
  const body = JSON.stringify({ ...event, type });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const id = "webhook-test";
  const key =
    scheme === "standard"
      ? Buffer.from(secret.slice("whsec_".length), "base64")
      : Buffer.from(secret);
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return new Request("http://localhost:8787/api/auth/polar/webhooks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${signature}`,
    },
    body: tamper ? body.replace("2000", "9000") : body,
  });
}

function setup() {
  const values = vi.fn().mockResolvedValue(undefined);
  const returning = vi.fn().mockResolvedValue([{ id: "subscription-record" }]);
  const set = vi.fn().mockReturnValue({
    where: vi.fn().mockReturnValue({ returning }),
  });
  const db = {
    query: {
      user: { findFirst: vi.fn().mockResolvedValue({ id: "user-test" }) },
      workspace: {
        findFirst: vi.fn().mockResolvedValue({ id: "workspace-test" }),
      },
      subscription: {
        findFirst: vi.fn().mockResolvedValue(undefined),
        findMany: vi.fn().mockResolvedValue([{ polarId: "subscription-test" }]),
      },
    },
    insert: vi.fn().mockReturnValue({ values }),
    update: vi.fn().mockReturnValue({ set }),
  };
  const auth = createAuth({
    db: db as unknown as DbClient,
    env: testEnv({ POLAR_WEBHOOK_SECRET: secret }),
  });
  return { auth, db, values, returning };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("Polar webhook signatures", () => {
  it.each(["standard", "legacy"] as const)(
    "accepts %s signatures and stores the 2026-10 subscription payload",
    async (scheme) => {
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      const { auth, values } = setup();
      const response = await auth.handler(signedRequest(scheme));
      expect(response.status).toBe(200);
      expect(values).toHaveBeenCalledWith(
        expect.objectContaining({
          polarId: "subscription-test",
          userId: "user-test",
          workspaceId: "workspace-test",
          currentPeriodStart: new Date("2026-10-04T00:00:00Z"),
          currentPeriodEnd: new Date("2026-11-04T00:00:00Z"),
          startedAt: new Date("2026-10-04T00:00:00Z"),
          lastPolarEventAt: new Date(eventTimestamp),
          productId: "product-test",
          cancelAtPeriodEnd: false,
          recurringInterval: "month",
          amount: 2000,
        })
      );
      expect(clearWorkspaceLimits).toHaveBeenCalledWith(
        expect.anything(),
        "workspace-test"
      );
    }
  );

  it("rejects a modified body before invoking the subscription handler", async () => {
    const { auth, db, values } = setup();
    const response = await auth.handler(
      signedRequest("standard", { tamper: true })
    );
    expect(response.status).toBe(403);
    expect(db.query.user.findFirst).not.toHaveBeenCalled();
    expect(values).not.toHaveBeenCalled();
  });

  it("records a second real subscription and reports the duplicate", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const report = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const { auth, db, values } = setup();
    db.query.subscription.findMany.mockResolvedValue([
      { polarId: "subscription-test" },
      { polarId: "older-subscription" },
    ]);
    expect((await auth.handler(signedRequest("standard"))).status).toBe(200);
    expect(values).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(
      "[Billing] Workspace has multiple ongoing subscriptions",
      {
        workspaceId: "workspace-test",
        polarIds: ["subscription-test", "older-subscription"],
      }
    );
  });

  it.each(["subscription.created", "subscription.updated"] as const)(
    "clears the cached plan when duplicate reporting fails for %s",
    async (type) => {
      vi.spyOn(console, "log").mockImplementation(() => undefined);
      const report = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      const { auth, db, values, returning } = setup();
      const error = new Error("Diagnostic query failed");
      db.query.subscription.findMany.mockRejectedValue(error);
      if (type === "subscription.updated") {
        db.query.subscription.findFirst.mockResolvedValue({
          id: "subscription-record",
          workspaceId: "workspace-test",
          lastPolarEventAt: null,
        });
      }

      const response = await auth.handler(signedRequest("standard", { type }));

      expect(response.status).toBe(200);
      expect(
        type === "subscription.created" ? values : returning
      ).toHaveBeenCalledOnce();
      expect(report).toHaveBeenCalledWith(
        "[Billing] Failed to report duplicate workspace subscriptions",
        { workspaceId: "workspace-test", error }
      );
      expect(clearWorkspaceLimits).toHaveBeenCalledWith(
        expect.anything(),
        "workspace-test"
      );
    }
  );
});
