import { describe, expect, it } from "vitest";
import {
  getCrossedUsageAlert,
  getReachedUsageAlert,
  getUsageMeter,
} from "./usage";

describe("getUsageMeter", () => {
  it("blocks free at the limit and paid plans past their grace", () => {
    expect(getUsageMeter("free", 5000)).toEqual({
      limit: 5000,
      blockedAt: 5000,
    });
    expect(getUsageMeter("hobby", 25_000)).toEqual({
      limit: 25_000,
      blockedAt: 27_500,
    });
    expect(getUsageMeter("pro", 50_000)).toEqual({
      limit: 50_000,
      blockedAt: 60_000,
    });
  });

  it("adds grace on top of an overridden limit", () => {
    expect(getUsageMeter("pro", 100_000).blockedAt).toBe(120_000);
  });

  it("rounds a fractional grace down", () => {
    expect(getUsageMeter("hobby", 505).blockedAt).toBe(555);
  });
});

describe("getCrossedUsageAlert", () => {
  const hobby = getUsageMeter("hobby", 25_000);

  it("fires each alert on the one use that reaches its threshold", () => {
    expect(getCrossedUsageAlert(hobby, 18_749)).toBe("warning");
    expect(getCrossedUsageAlert(hobby, 22_499)).toBe("critical");
    expect(getCrossedUsageAlert(hobby, 24_999)).toBe("exhausted");
    expect(getCrossedUsageAlert(hobby, 27_499)).toBe("paused");
  });

  it("stays quiet between thresholds", () => {
    expect(getCrossedUsageAlert(hobby, 18_750)).toBeUndefined();
    expect(getCrossedUsageAlert(hobby, 25_000)).toBeUndefined();
    expect(getCrossedUsageAlert(hobby, 27_500)).toBeUndefined();
  });

  it("pauses a plan without grace the moment it reaches the limit", () => {
    expect(getCrossedUsageAlert(getUsageMeter("free", 100), 99)).toBe("paused");
  });
});

describe("getReachedUsageAlert", () => {
  const hobby = getUsageMeter("hobby", 25_000);

  it("names the highest alert usage has reached", () => {
    expect(getReachedUsageAlert(hobby, 18_000)).toBeUndefined();
    expect(getReachedUsageAlert(hobby, 18_750)).toBe("warning");
    expect(getReachedUsageAlert(hobby, 26_000)).toBe("exhausted");
    expect(getReachedUsageAlert(hobby, 30_000)).toBe("paused");
  });
});
