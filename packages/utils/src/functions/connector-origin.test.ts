import { describe, expect, it } from "vitest";
import { connectorOrigin } from "./connector-origin";

describe("connectorOrigin", () => {
  it("prefers the client metadata origin over a loopback callback", () => {
    expect(
      connectorOrigin(
        "https://chatgpt.com/oauth/codex/client.json",
        "http://localhost:8080/callback"
      )
    ).toBe("https://chatgpt.com");
  });

  it("omits callback paths, queries and fragments", () => {
    expect(
      connectorOrigin(
        "opaque",
        "https://claude.ai/callback?state=value#fragment"
      )
    ).toBe("https://claude.ai");
    expect(connectorOrigin("opaque", "cursor://editor/callback")).toBe(
      "cursor:"
    );
  });

  it("does not infer a brand from a name or credentials", () => {
    expect(connectorOrigin("Claude", null)).toBeNull();
    expect(
      connectorOrigin("opaque", "https://example.com@claude.ai")
    ).toBeNull();
    expect(connectorOrigin("opaque", "invalid")).toBeNull();
  });
});
