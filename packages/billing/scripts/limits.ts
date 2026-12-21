/**
 * Show or raise one workspace's limits.
 *
 *   pnpm limits:set <slug-or-id>
 *   pnpm limits:set <slug-or-id> --max-api-requests 100000 --reason "…" [--expires 2027-03-01]
 *   pnpm limits:set <slug-or-id> --max-members plan --reason "…"
 *   pnpm limits:set <slug-or-id> --clear
 *
 * With no flags it only prints. An override only ever raises a limit: the
 * workspace gets the higher of its plan's and the override's, so a deal never
 * holds back an upgrade. A limit set to `plan` goes back to the plan's value;
 * `--clear` drops the whole override. Connects with DIRECT_URL or
 * DATABASE_URL, and clears the cached limits when REDIS_URL and REDIS_TOKEN
 * are set (otherwise the change applies within a minute). Both can live in
 * packages/billing/.env.
 */
import { parseArgs } from "node:util";
import { schema, workspace, workspaceLimitOverride } from "@marble/db/schema";
import { Redis } from "@upstash/redis";
import { eq, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { LIMIT_KEYS, type LimitKey, PLAN_LIMITS } from "../src/plans";
import { clearWorkspaceLimits, loadWorkspaceLimits } from "../src/server";

const flagFor = (key: LimitKey) =>
  key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

function fail(message: string): never {
  console.error(`limits:set: ${message}`);
  process.exit(1);
}

function parseLimit(flag: string, value: string): number | null {
  if (value === "plan") {
    return null;
  }
  // Number("") is 0: an empty shell variable must not become a zero cap.
  const limit = value.trim() === "" ? Number.NaN : Number(value);
  if (!(Number.isSafeInteger(limit) && limit >= 0)) {
    fail(`--${flag} takes a whole number of at least 0, or "plan"`);
  }
  return limit;
}

function parseExpiry(value: string): Date | null {
  if (value === "never") {
    return null;
  }
  const expiresAt = new Date(value);
  if (Number.isNaN(expiresAt.getTime())) {
    fail(`--expires takes a date such as 2027-03-01, or "never"`);
  }
  if (expiresAt <= new Date()) {
    fail("--expires must be in the future");
  }
  return expiresAt;
}

try {
  process.loadEnvFile();
} catch {
  // No .env: the environment alone has to carry the connection settings.
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    ...Object.fromEntries(
      LIMIT_KEYS.map((key) => [flagFor(key), { type: "string" as const }])
    ),
    reason: { type: "string" },
    expires: { type: "string" },
    clear: { type: "boolean" },
  },
});

const target = positionals[0];
if (!target || positionals.length > 1) {
  fail("pass one workspace slug or id");
}

const changes: Partial<Record<LimitKey, number | null>> = {};
for (const key of LIMIT_KEYS) {
  const value = (values as Record<string, unknown>)[flagFor(key)];
  if (typeof value === "string") {
    changes[key] = parseLimit(flagFor(key), value);
  }
}
const expiresAt =
  typeof values.expires === "string" ? parseExpiry(values.expires) : undefined;
const isUpdate = Object.keys(changes).length > 0 || expiresAt !== undefined;
const reason = typeof values.reason === "string" ? values.reason.trim() : "";

if (values.clear && isUpdate) {
  fail("--clear cannot be combined with limits or --expires");
}
if (isUpdate && !reason) {
  fail('say why with --reason "…"; it is stored with the override');
}

const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  fail("set DIRECT_URL or DATABASE_URL");
}

async function main(target: string, connectionString: string) {
  const pool = new Pool({ connectionString });
  const db = drizzle({ client: pool, schema });

  try {
    // Slugs and ids are each unique, but a slug may equal another
    // workspace's id; never guess which one was meant.
    const matches = await db.query.workspace.findMany({
      where: or(eq(workspace.slug, target), eq(workspace.id, target)),
      columns: { id: true, name: true, slug: true },
    });
    const [found] = matches;
    if (!found) {
      fail(`no workspace has the slug or id "${target}"`);
    }
    if (matches.length > 1) {
      fail(
        `"${target}" is one workspace's id and another's slug (${matches
          .map((match) => `${match.name}: ${match.id}`)
          .join(", ")}); fix the slug before setting limits`
      );
    }
    console.log(
      `${found.name} (${found.slug}, ${found.id}) on ${new URL(connectionString).host}`
    );

    if (values.clear) {
      await db
        .delete(workspaceLimitOverride)
        .where(eq(workspaceLimitOverride.workspaceId, found.id));
    } else if (isUpdate) {
      await db
        .insert(workspaceLimitOverride)
        .values({
          workspaceId: found.id,
          ...changes,
          reason,
          expiresAt: expiresAt ?? null,
        })
        .onConflictDoUpdate({
          target: workspaceLimitOverride.workspaceId,
          set: {
            ...changes,
            reason,
            ...(expiresAt === undefined ? {} : { expiresAt }),
            updatedAt: new Date(),
          },
        });
    }

    if (values.clear || isUpdate) {
      const cleared =
        process.env.REDIS_URL && process.env.REDIS_TOKEN
          ? await clearWorkspaceLimits(
              new Redis({
                url: process.env.REDIS_URL,
                token: process.env.REDIS_TOKEN,
              }),
              found.id
            )
          : false;
      // A request that read the old row just before the clear can cache it
      // again, so even a clear only promises the change within a minute.
      console.log(
        cleared
          ? "Cleared the cached limits: checks use these from the next request, at most a minute later."
          : "Cached limits were not cleared (no REDIS_URL/REDIS_TOKEN, or Redis failed): checks use these within a minute."
      );
    }

    const override = await db.query.workspaceLimitOverride.findFirst({
      where: eq(workspaceLimitOverride.workspaceId, found.id),
    });
    const { plan, limits, period } = await loadWorkspaceLimits(db, found.id);

    console.log(
      `Plan ${plan}, usage period ${period.start.toISOString()} to ${period.end.toISOString()}`
    );
    if (override) {
      const expiry = override.expiresAt
        ? `expires ${override.expiresAt.toISOString()}`
        : "never expires";
      console.log(`Override: "${override.reason}", ${expiry}`);
    } else {
      console.log("No override");
    }
    console.table(
      Object.fromEntries(
        LIMIT_KEYS.map((key) => [
          key,
          {
            plan: PLAN_LIMITS[plan][key],
            override: override?.[key] ?? "",
            effective: limits[key],
          },
        ])
      )
    );
  } finally {
    await pool.end();
  }
}

main(target, connectionString).catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
