import { describe, expect, it } from "vitest";
import { getBillingPeriod, resolveLimits } from "./limits";

const NOW = new Date("2026-12-21T12:00:00.000Z");

describe("resolveLimits", () => {
  it("returns the plan's limits when there is no override", () => {
    const limits = resolveLimits("pro", null, NOW);
    expect(limits.maxApiRequests).toBe(50_000);
    expect(limits.maxMembers).toBe(10);
  });

  it("replaces only the limits the override sets", () => {
    const limits = resolveLimits(
      "pro",
      { maxApiRequests: 100_000, maxMembers: null, expiresAt: null },
      NOW
    );
    expect(limits.maxApiRequests).toBe(100_000);
    expect(limits.maxMembers).toBe(10);
    expect(limits.maxWebhookEvents).toBe(1000);
    expect(limits.features.aiAssistant).toBe(true);
  });

  it("never lowers a limit below the plan's", () => {
    const override = { maxApiRequests: 20_000, expiresAt: null };

    expect(resolveLimits("free", override, NOW).maxApiRequests).toBe(20_000);
    // The same deal after an upgrade to Pro: the plan's 50k wins.
    expect(resolveLimits("pro", override, NOW).maxApiRequests).toBe(50_000);
  });

  it("applies an override until it expires", () => {
    const override = {
      maxApiRequests: 100_000,
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    };
    expect(resolveLimits("pro", override, NOW).maxApiRequests).toBe(100_000);
    expect(
      resolveLimits("pro", override, new Date("2027-01-01T00:00:00.000Z"))
        .maxApiRequests
    ).toBe(50_000);
  });

  it("keeps a free workspace's override when it has no paid plan", () => {
    const limits = resolveLimits(
      "free",
      { maxApiRequests: 20_000, expiresAt: null },
      NOW
    );
    expect(limits.maxApiRequests).toBe(20_000);
    expect(limits.maxMembers).toBe(1);
  });
});

describe("getBillingPeriod", () => {
  it("uses the subscription's period while it grants a plan", () => {
    const period = getBillingPeriod(
      {
        status: "active",
        cancelAtPeriodEnd: true,
        currentPeriodStart: new Date("2026-11-27T09:26:14.858Z"),
        currentPeriodEnd: new Date("2026-12-27T09:26:14.858Z"),
      },
      new Date("2025-10-01T00:00:00.000Z"),
      NOW
    );
    expect(period).toEqual({
      start: new Date("2026-11-27T09:26:14.858Z"),
      end: new Date("2026-12-27T09:26:14.858Z"),
    });
  });

  it("falls back to a window from the workspace's creation day", () => {
    const period = getBillingPeriod(
      null,
      new Date(2025, 9, 25, 8, 0, 0),
      new Date(2026, 11, 21, 12, 0, 0)
    );
    expect(period).toEqual({
      start: new Date(2026, 10, 25),
      end: new Date(2026, 11, 25),
    });
  });

  it("clamps a creation day the month does not have", () => {
    const period = getBillingPeriod(
      null,
      new Date(2025, 0, 31),
      new Date(2026, 1, 15)
    );
    expect(period).toEqual({
      start: new Date(2026, 0, 31),
      end: new Date(2026, 1, 28),
    });
  });

  it("uses the calendar month when the workspace is unknown", () => {
    const period = getBillingPeriod(null, null, new Date(2026, 11, 21));
    expect(period).toEqual({
      start: new Date(2026, 11, 1),
      end: new Date(2027, 0, 1),
    });
  });
});
