import {
  API_KEY_DRAFT_READ_SCOPES,
  API_KEY_READ_SCOPES,
  API_KEY_WRITE_SCOPES,
} from "@marble/utils/api-key-scopes";
import { describe, expect, it } from "vitest";
import { apiScopesForOAuth } from "./key-authorization";

describe("apiScopesForOAuth", () => {
  it("lets content:read read everything, drafts included, and write nothing", () => {
    const scopes = apiScopesForOAuth(["content:read", "offline_access"]);
    expect(scopes).toEqual(
      expect.arrayContaining([
        ...API_KEY_READ_SCOPES,
        ...API_KEY_DRAFT_READ_SCOPES,
      ])
    );
    for (const scope of API_KEY_WRITE_SCOPES) {
      expect(scopes).not.toContain(scope);
    }
  });

  it("lets content:write read and write", () => {
    expect(apiScopesForOAuth(["content:write"])).toEqual(
      expect.arrayContaining([
        ...API_KEY_READ_SCOPES,
        ...API_KEY_DRAFT_READ_SCOPES,
        ...API_KEY_WRITE_SCOPES,
      ])
    );
  });

  it("grants nothing for scopes outside content", () => {
    expect(apiScopesForOAuth(["offline_access", "openid"])).toEqual([]);
  });
});
