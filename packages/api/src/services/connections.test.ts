import { createRecordId } from "@marble/db/id";
import {
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
} from "@marble/db/schema";
import { createTestDatabase, type TestDatabase } from "@marble/db/testing";
import { createRouterClient } from "@orpc/server";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectionsRouter } from "../routers/connections";
import {
  createTestContext,
  seedMember,
  seedUser,
  seedWorkspace,
  sessionFor,
} from "../testing";

let testDb: TestDatabase;
beforeAll(async () => {
  testDb = await createTestDatabase();
});
afterAll(async () => {
  await testDb.close();
});

async function seedGrant(workspaceId: string, userId: string) {
  const clientId = createRecordId();
  await testDb.db.insert(oauthClient).values({
    clientId,
    name: "Claude",
    redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
    createdAt: new Date(),
  });
  const now = new Date();
  const [consent] = await testDb.db
    .insert(oauthConsent)
    .values({
      clientId,
      userId,
      referenceId: workspaceId,
      scopes: ["content:read", "offline_access"],
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await testDb.db.insert(oauthRefreshToken).values({
    token: createRecordId(),
    clientId,
    userId,
    referenceId: workspaceId,
    scopes: ["content:read", "offline_access"],
    expiresAt: new Date(Date.now() + 60_000),
    createdAt: now,
  });
  if (!consent) {
    throw new Error("could not seed a grant");
  }
  return { consentId: consent.id, clientId };
}

async function fixture() {
  const owner = await seedUser(testDb.db);
  const teammate = await seedUser(testDb.db);
  const workspace = await seedWorkspace(testDb.db, owner.id);
  await seedMember(testDb.db, workspace.id, teammate.id, "member");
  const clientFor = (user: typeof owner) =>
    createRouterClient(connectionsRouter, {
      context: createTestContext(testDb.db, { session: sessionFor(user) })
        .context,
    });
  return { owner, teammate, workspace, clientFor };
}

describe("connections", () => {
  it("shows members their own grants and owners every grant", async () => {
    const f = await fixture();
    await seedGrant(f.workspace.id, f.owner.id);
    await seedGrant(f.workspace.id, f.teammate.id);
    const input = { workspaceId: f.workspace.id };

    expect(await f.clientFor(f.owner).list(input)).toHaveLength(2);
    const mine = await f.clientFor(f.teammate).list(input);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      application: { name: "Claude", origin: "https://claude.ai" },
      isMine: true,
      scopes: ["content:read", "offline_access"],
    });
  });

  it("lets only owners and admins revoke someone else's grant", async () => {
    const f = await fixture();
    const ownersGrant = await seedGrant(f.workspace.id, f.owner.id);
    const teammatesGrant = await seedGrant(f.workspace.id, f.teammate.id);

    await expect(
      f.clientFor(f.teammate).revoke({
        workspaceId: f.workspace.id,
        id: ownersGrant.consentId,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await f.clientFor(f.owner).revoke({
      workspaceId: f.workspace.id,
      id: teammatesGrant.consentId,
    });
    expect(
      await testDb.db.query.oauthConsent.findFirst({
        where: eq(oauthConsent.id, teammatesGrant.consentId),
      })
    ).toBeUndefined();
    const refresh = await testDb.db.query.oauthRefreshToken.findFirst({
      where: eq(oauthRefreshToken.clientId, teammatesGrant.clientId),
    });
    // Revocation deletes the grant's tokens.
    expect(refresh).toBeUndefined();
  });

  it("doesn't reach grants in another workspace", async () => {
    const f = await fixture();
    const other = await seedWorkspace(testDb.db, f.owner.id);
    const grant = await seedGrant(other.id, f.owner.id);

    await expect(
      f.clientFor(f.owner).revoke({
        workspaceId: f.workspace.id,
        id: grant.consentId,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
