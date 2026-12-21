import { cimd } from "@better-auth/cimd";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { mcp } from "@better-auth/mcp";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { clearWorkspaceLimits } from "@marble/billing/server";
import type { DbClient } from "@marble/db";
import { createRecordId } from "@marble/db/id";
import {
  account,
  accountRelations,
  invitation,
  invitationRelations,
  jwks,
  member,
  memberRelations,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthClientResource,
  oauthConsent,
  oauthRefreshToken,
  oauthResource,
  session,
  sessionRelations,
  user,
  userRelations,
  verification,
  verificationRelations,
  workspace,
  workspaceRelations,
} from "@marble/db/schema";
import { type AuthMailer, createAuthMailer } from "@marble/email";
import {
  checkout,
  polar,
  portal,
  usage,
  webhooks,
} from "@polar-sh/better-auth";
import { Redis } from "@upstash/redis";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { emailOTP, jwt, organization } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { customAlphabet } from "nanoid";
import { clearMembership, findMembership } from "./access";
import { trackRegistrationCompleted } from "./analytics";
import type { AuthEnv } from "./env";
import {
  createAuthor,
  storeUserImage,
  validateWorkspaceName,
  validateWorkspaceSchema,
  validateWorkspaceSlug,
  validateWorkspaceTimezone,
} from "./hooks";
import {
  asPublicClientTokenRequest,
  fetchClientMetadataResource,
  GRANTS_CLAIM,
  indexAuthorizationCode,
  isRevokedAuthorizationCode,
  OAUTH_SCOPES,
  WORKSPACE_CLAIM,
} from "./oauth";
import { startWorkspaceCheckout } from "./polar/checkout";
import { createPolarAuthClient } from "./polar/client";
import {
  createPolarCustomer,
  deletePolarCustomer,
  updatePolarCustomer,
} from "./polar/customer";
import { handleCustomerCreated } from "./polar/customer.created";
import { handleSubscriptionCanceled } from "./polar/subscription.canceled";
import { handleSubscriptionCreated } from "./polar/subscription.created";
import { handleSubscriptionRevoked } from "./polar/subscription.revoked";
import { handleSubscriptionUpdated } from "./polar/subscription.updated";
import {
  getWorkspaceMembershipLimit,
  guardWorkspaceInviteSeat,
} from "./subscription";
import { resolveSignupTimezone } from "./timezone";
import { findWorkspaceToActivate } from "./workspace";

export type { AuthEnv } from "./env";

const nanoid = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 6);

function getBodyString(body: unknown, key: string) {
  if (!(body && typeof body === "object" && key in body)) {
    return;
  }
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** Endpoints that can answer with a redirect carrying a new code. */
const CODE_ISSUING_PATHS = new Set([
  "/oauth2/authorize",
  "/oauth2/continue",
  "/oauth2/consent",
]);

/**
 * The authorization code in an endpoint's answer: a JSON `{ url }`, a
 * redirect response, or a thrown redirect, each pointing at the client's
 * redirect URI with `code` in its query.
 */
function issuedAuthorizationCode(returned: unknown): string | null {
  let target: unknown;
  if (returned instanceof Response) {
    target = returned.headers.get("location");
  } else if (returned && typeof returned === "object") {
    const value = returned as {
      url?: unknown;
      headers?: Headers | Record<string, unknown>;
    };
    target =
      value.url ??
      (value.headers instanceof Headers
        ? value.headers.get("location")
        : value.headers?.location);
  }
  if (typeof target !== "string") {
    return null;
  }
  try {
    return new URL(target).searchParams.get("code");
  } catch {
    return null;
  }
}

function activeWorkspaceOf(session: Record<string, unknown>) {
  const value = session.activeOrganizationId;
  return typeof value === "string" && value ? value : null;
}

function cloudflareTimezone(request: Request | undefined) {
  return (request as { cf?: { timezone?: unknown } } | undefined)?.cf?.timezone;
}

async function sendOnboardingEmails(
  mailer: AuthMailer,
  user: { email?: string | null }
) {
  if (!user.email) {
    return;
  }

  try {
    await mailer.sendWelcomeEmail({
      userEmail: user.email,
    });
  } catch (err) {
    console.error("Failed to send welcome email:", err);
  }

  try {
    const scheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await mailer.sendFounderEmail({
      userEmail: user.email,
      scheduledAt,
    });
  } catch (err) {
    console.error("Failed to schedule founder email:", err);
  }
}

/**
 * Builds Marble's better-auth instance. A factory rather than a singleton
 * because the Worker's Hyperdrive client belongs to one invocation.
 */
export function createAuth({ db, env }: { db: DbClient; env: AuthEnv }) {
  const redis = new Redis({ url: env.REDIS_URL, token: env.REDIS_TOKEN });
  const mailer = createAuthMailer({
    resendApiKey: env.RESEND_API_KEY,
    development: env.MODE === "dev",
  });
  const polarClient = createPolarAuthClient(
    env.POLAR_ACCESS_TOKEN,
    env.POLAR_SERVER
  );
  // Deleting a workspace removes its members before afterDeleteOrganization
  // runs, so their IDs are read first to clear their cached memberships.
  const membersOfDeletedWorkspaces = new Map<string, string[]>();

  /**
   * The consent page names the workspace it showed. If the session's active
   * workspace changed since (another tab), refuse rather than grant access to
   * a workspace the user didn't pick. Required whenever the page drives the
   * flow; MCP clients never call these endpoints themselves.
   */
  async function assertShownWorkspace(ctx: { body?: unknown }) {
    const shownWorkspaceId = getBodyString(ctx.body, "workspaceId");
    const session = await getSessionFromCtx(ctx as never);
    const activeWorkspaceId = session
      ? activeWorkspaceOf(session.session)
      : null;
    if (!(shownWorkspaceId && shownWorkspaceId === activeWorkspaceId)) {
      throw new APIError("BAD_REQUEST", {
        error: "invalid_request",
        error_description:
          "The selected workspace changed. Reload the page and try again.",
      });
    }
  }

  async function narrowExistingGrant(ctx: {
    body?: unknown;
    context: { secret: string };
  }) {
    const chosen = getBodyString(ctx.body, "scope");
    const oauthQuery = getBodyString(ctx.body, "oauth_query");
    if (chosen === undefined || !oauthQuery) {
      return;
    }
    if (!(await verifyOAuthQueryParams(oauthQuery, ctx.context.secret))) {
      throw new APIError("BAD_REQUEST", { error: "invalid_signature" });
    }
    const clientId = new URLSearchParams(oauthQuery).get("client_id");
    const session = await getSessionFromCtx(ctx as never);
    const workspaceId = session ? activeWorkspaceOf(session.session) : null;
    if (!(clientId && session && workspaceId)) {
      return;
    }

    const existing = await db.query.oauthConsent.findFirst({
      where: and(
        eq(oauthConsent.clientId, clientId),
        eq(oauthConsent.userId, session.user.id),
        eq(oauthConsent.referenceId, workspaceId)
      ),
      columns: { id: true, scopes: true },
    });
    if (!existing) {
      return;
    }
    const chosenScopes = new Set(chosen.split(" ").filter(Boolean));
    const narrowed = existing.scopes.filter((scope) => chosenScopes.has(scope));
    if (narrowed.length !== existing.scopes.length) {
      await db
        .update(oauthConsent)
        .set({ scopes: narrowed, updatedAt: new Date() })
        .where(eq(oauthConsent.id, existing.id));
    }
  }

  const auth = betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.APP_URL],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user,
        session,
        account,
        verification,
        workspace,
        organization: workspace,
        member,
        invitation,
        userRelations,
        sessionRelations,
        accountRelations,
        verificationRelations,
        workspaceRelations,
        memberRelations,
        invitationRelations,
        // OAuth server for MCP clients (jwt, mcp and cimd plugins below).
        jwks,
        oauthClient,
        oauthResource,
        oauthClientResource,
        oauthRefreshToken,
        oauthAccessToken,
        oauthConsent,
        oauthClientAssertion,
      },
    }),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/oauth2/authorize") {
          // Marble serves one protected resource. A client that leaves out
          // RFC 8707 `resource` would otherwise get an opaque token the MCP
          // server can't verify, so the MCP resource is the default audience.
          if (!ctx.query?.resource) {
            return {
              context: {
                query: { ...ctx.query, resource: env.MCP_RESOURCE_URL },
              },
            };
          }
          return;
        }

        if (ctx.path === "/oauth2/continue") {
          // The workspace shown on the page must still be the active one, or
          // a switch in another tab could bind the grant elsewhere.
          await assertShownWorkspace(ctx);
          // The consent page sends the permissions the user left checked. If
          // the app already holds a broader grant for this workspace, narrow
          // it first: Better Auth would otherwise skip consent and reissue
          // the broader scopes.
          await narrowExistingGrant(ctx);
          return;
        }

        if (ctx.path === "/oauth2/token") {
          const tokenRequest = await asPublicClientTokenRequest(
            db,
            ctx.request,
            ctx.body
          );
          if (tokenRequest.kind === "client_id_mismatch") {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_client",
              error_description:
                "client_id does not match the client assertion.",
            });
          }
          if (getBodyString(ctx.body, "grant_type") === "authorization_code") {
            const code = getBodyString(ctx.body, "code");
            if (code && (await isRevokedAuthorizationCode(redis, code))) {
              throw new APIError("BAD_REQUEST", {
                error: "invalid_grant",
                error_description: "This authorization was revoked.",
              });
            }
          }
          return tokenRequest.kind === "public"
            ? {
                context: {
                  body: tokenRequest.body,
                  request: tokenRequest.request,
                },
              }
            : undefined;
        }

        if (ctx.path === "/oauth2/consent") {
          if (ctx.body?.accept === true) {
            await assertShownWorkspace(ctx);
          }
          return;
        }

        if (ctx.path !== "/checkout") {
          return;
        }

        const session = await getSessionFromCtx(ctx);

        if (!session) {
          throw new APIError("UNAUTHORIZED", {
            message: "You must be logged in to checkout",
          });
        }

        // Complete checkout here so the adapter cannot create it outside the
        // workspace lock and subscription checks.
        return ctx.json(
          await startWorkspaceCheckout({
            db,
            redis,
            polar: polarClient,
            env,
            userId: session.user.id,
            body: ctx.body ?? {},
          })
        );
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (CODE_ISSUING_PATHS.has(ctx.path)) {
          // Index any authorization code just issued under its grant, so a
          // revocation can refuse it before it's exchanged.
          const code = issuedAuthorizationCode(ctx.context.returned);
          if (code) {
            await indexAuthorizationCode(
              redis,
              (key) => ctx.context.internalAdapter.findVerificationValue(key),
              code
            );
          }
          return;
        }

        // leaveOrganization deletes the member without running the
        // organization hooks, so the cached membership is cleared here.
        if (ctx.path !== "/organization/leave") {
          return;
        }

        const organizationId = getBodyString(ctx.body, "organizationId");
        const session = await getSessionFromCtx(ctx);

        if (organizationId && session) {
          await clearMembership(redis, organizationId, session.user.id);
        }
      }),
    },
    secondaryStorage: {
      get: async (key) => await redis.get(key),
      getAndDelete: async (key) => await redis.getdel(key),
      // TTL applies only when the counter is created (EXPIRE NX), so the
      // rate-limit window never slides forward on later increments.
      increment: async (key, ttl) => {
        const [count] = await redis
          .multi()
          .incr(key)
          .expire(key, ttl, "NX")
          .exec<[number, number]>();
        return count;
      },
      set: async (key, value, ttl) => {
        if (ttl) {
          await redis.set(key, value, { ex: ttl });
        } else {
          await redis.set(key, value);
        }
      },
      delete: async (key) => {
        await redis.del(key);
      },
    },
    session: {
      storeSessionInDatabase: true,
      preserveSessionInDatabase: true,
    },
    emailAndPassword: {
      enabled: true,
      sendResetPassword: async ({ user, url }, _request) => {
        await mailer.sendResetPassword({
          userEmail: user.email,
          resetLink: url,
        });
      },
      // requireEmailVerification: true,
      // autoSignIn: true
      // ideally that would prevent a session being created on signup
      // problem is after otp verification user has to login again and
      // I don't really like the experience so we'll allow session creation
      // but block unverified users via the middleware
    },
    emailVerification: {
      afterEmailVerification: async (user) => {
        await sendOnboardingEmails(mailer, user);
      },
    },
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      },
      github: {
        clientId: env.GITHUB_ID,
        clientSecret: env.GITHUB_SECRET,
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
      useSecureCookies: env.MODE !== "dev",
      database: {
        // Prisma applied @default(cuid()) in the client; Drizzle has no DB default.
        generateId: () => createRecordId(),
        joins: true,
      },
      // Share the session cookie with sibling subdomains so the API Worker
      // can read it. Unset in development, where localhost already shares it.
      ...(env.AUTH_COOKIE_DOMAIN && {
        crossSubDomainCookies: {
          enabled: true,
          domain: env.AUTH_COOKIE_DOMAIN,
        },
      }),
      cookiePrefix: env.AUTH_COOKIE_PREFIX,
    },
    organization: {
      modelName: "workspace",
    },
    plugins: [
      polar({
        client: polarClient,
        createCustomerOnSignUp: false,
        authenticatedUsersOnly: true,
        use: [
          portal(),
          usage(),
          checkout({
            products: [
              {
                productId: env.POLAR_HOBBY_MONTHLY_PRODUCT_ID,
                slug: "hobby",
              },
              {
                productId: env.POLAR_HOBBY_YEARLY_PRODUCT_ID,
                slug: "hobby-yearly",
              },
              {
                productId: env.POLAR_PRO_MONTHLY_PRODUCT_ID,
                slug: "pro",
              },
              {
                productId: env.POLAR_PRO_YEARLY_PRODUCT_ID,
                slug: "pro-yearly",
              },
            ],
            successUrl: env.POLAR_SUCCESS_URL,
          }),
          ...(env.POLAR_WEBHOOK_SECRET
            ? [
                webhooks({
                  secret: env.POLAR_WEBHOOK_SECRET,
                  onCustomerCreated: async (payload) => {
                    await handleCustomerCreated(payload);
                  },
                  onSubscriptionCreated: async (payload) => {
                    await handleSubscriptionCreated(db, redis, payload);
                  },
                  onSubscriptionUpdated: async (payload) => {
                    await handleSubscriptionUpdated(db, redis, payload);
                  },
                  onSubscriptionCanceled: async (payload) => {
                    await handleSubscriptionCanceled(db, redis, payload);
                  },
                  onSubscriptionRevoked: async (payload) => {
                    await handleSubscriptionRevoked(db, redis, payload);
                  },
                }),
              ]
            : []),
        ],
      }),
      organization({
        // Seats come from the workspace's plan. Better Auth enforces this when an
        // invitation is accepted and when a member is added directly, which is
        // what keeps seats bought on a trial from outliving the downgrade.
        membershipLimit: (_user, organization) =>
          getWorkspaceMembershipLimit(db, organization.id),
        schema: {
          organization: {
            additionalFields: {
              timezone: {
                type: "string",
                input: true,
                required: false,
              },
            },
          },
        },
        async sendInvitationEmail(data) {
          const inviteLink = `${env.APP_URL}/join/${data.id}`;
          await mailer.sendInviteEmail({
            inviteeEmail: data.email,
            inviterName: data.inviter.user.name,
            inviterEmail: data.inviter.user.email,
            workspaceName: data.organization.name,
            inviteLink,
          });
        },
        organizationHooks: {
          afterCreateOrganization: async ({ organization, user }) => {
            await createAuthor(db, user, organization);
          },
          afterAcceptInvitation: async ({ user, organization }) => {
            await createAuthor(db, user, organization);
          },
          afterRemoveMember: async ({ user, organization }) => {
            await clearMembership(redis, organization.id, user.id);
          },
          afterUpdateMemberRole: async ({ user, organization }) => {
            await clearMembership(redis, organization.id, user.id);
          },
          beforeDeleteOrganization: async ({ organization }) => {
            const members = await db
              .select({ userId: member.userId })
              .from(member)
              .where(eq(member.organizationId, organization.id));
            membersOfDeletedWorkspaces.set(
              organization.id,
              members.map((row) => row.userId)
            );
          },
          afterDeleteOrganization: async ({ organization }) => {
            const userIds =
              membersOfDeletedWorkspaces.get(organization.id) ?? [];
            membersOfDeletedWorkspaces.delete(organization.id);
            await Promise.all([
              clearWorkspaceLimits(redis, organization.id),
              ...userIds.map((userId) =>
                clearMembership(redis, organization.id, userId)
              ),
            ]);
          },
          beforeCreateOrganization: async ({ organization }) => {
            await validateWorkspaceSchema({
              slug: organization.slug,
              name: organization.name,
              timezone: organization.timezone,
            });
          },
          beforeUpdateOrganization: async ({ organization }) => {
            if (organization.slug) {
              await validateWorkspaceSlug(organization.slug);
            }
            if (organization.name) {
              await validateWorkspaceName(organization.name);
            }
            if (organization.timezone) {
              await validateWorkspaceTimezone(organization.timezone);
            }
          },
          beforeCreateInvitation: async ({ organization }) => {
            await guardWorkspaceInviteSeat(db, organization.id);
          },
        },
      }),
      // OAuth 2.1 authorization server for MCP clients (MAB-202). Access
      // tokens are JWTs bound to the MCP resource and to one workspace; the
      // API Worker verifies them on /v1 content routes.
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: env.MCP_RESOURCE_URL,
        scopes: [...OAUTH_SCOPES],
        // One dashboard page handles sign-in hand-off, workspace choice and
        // consent; it routes on the signed query it receives.
        loginPage: `${env.APP_URL}/oauth/consent`,
        consentPage: `${env.APP_URL}/oauth/consent`,
        postLogin: {
          page: `${env.APP_URL}/oauth/consent`,
          // Every authorization asks which workspace to connect. Continuing
          // from the page is accepted only for a verified user whose active
          // workspace is one they belong to.
          shouldRedirect: async ({ session, user, isContinuation }) => {
            if (!(isContinuation && user.emailVerified)) {
              return true;
            }
            const workspaceId = activeWorkspaceOf(session);
            if (!workspaceId) {
              return true;
            }
            return !(await findMembership({ db, redis }, workspaceId, user.id));
          },
          // The grant is bound to the selected workspace. Better Auth stores
          // it on the consent and tokens, so switching the dashboard's
          // workspace later never moves an existing grant.
          consentReferenceId: async ({ session, user }) => {
            // The dashboard serves nothing to unverified users; neither does
            // this. Checked here because this runs before any code is issued.
            if (!user.emailVerified) {
              throw new APIError("FORBIDDEN", {
                error: "access_denied",
                error_description: "Verify your email address first.",
              });
            }
            const workspaceId = activeWorkspaceOf(session);
            if (
              !(
                workspaceId &&
                (await findMembership({ db, redis }, workspaceId, user.id))
              )
            ) {
              throw new APIError("FORBIDDEN", {
                error: "access_denied",
                error_description: "Choose a workspace you belong to.",
              });
            }
            return workspaceId;
          },
        },
        // The workspace, and the grants the user holds in it, which lets a
        // revoked-then-recreated grant reject the old grant's tokens.
        customAccessTokenClaims: async ({ user: grantee, referenceId }) => {
          if (!(referenceId && grantee)) {
            return {};
          }
          const grants = await db
            .select({ id: oauthConsent.id })
            .from(oauthConsent)
            .where(
              and(
                eq(oauthConsent.userId, grantee.id),
                eq(oauthConsent.referenceId, referenceId)
              )
            );
          return {
            [WORKSPACE_CLAIM]: referenceId,
            [GRANTS_CLAIM]: grants.map((grant) => grant.id),
          };
        },
        // Claude, Codex and Cursor discover their client through CIMD. Some
        // clients and MCP Inspector still register dynamically, so public
        // dynamic registration can be switched on per environment.
        allowDynamicClientRegistration: env.OAUTH_DYNAMIC_REGISTRATION === "on",
        allowUnauthenticatedClientRegistration:
          env.OAUTH_DYNAMIC_REGISTRATION === "on",
        clientRegistrationDefaultApplicationType: "infer",
        // Client credentials have no user and so no workspace to bind to.
        grantTypes: ["authorization_code", "refresh_token"],
      }),
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
      emailOTP({
        async sendVerificationOTP({ email, otp, type }) {
          await mailer.sendVerificationEmail({
            userEmail: email,
            otp,
            type,
          });
        },
      }),
    ],

    databaseHooks: {
      // To set active organization when a session is created
      // This works but only when user isnt a new user i.e they already have an organization
      // for new users the middleware redirects them to create a workspace (organization)
      session: {
        create: {
          before: async (session) => {
            try {
              const organization = await findWorkspaceToActivate(
                db,
                session.userId
              );
              return {
                data: {
                  ...session,
                  activeOrganizationId: organization?.id || null,
                },
              };
            } catch (_error) {
              // If there's an error, create the session without an active org
              return { data: session };
            }
          },
        },
      },
      user: {
        create: {
          after: async (user, context) => {
            const avatar = await storeUserImage(env, user);
            if (avatar) {
              const { internalAdapter } = await auth.$context;
              // Better Auth also refreshes Redis sessions when a user changes.
              await internalAdapter.updateUser(user.id, {
                image: avatar.avatarUrl,
              });
              user.image = avatar.avatarUrl;
            }

            if (user.emailVerified) {
              await sendOnboardingEmails(mailer, user);
            }

            const email = user.email || "";
            const raw = email.split("@")[0] || "";
            const base = raw
              .toLowerCase()
              .replace(/[^a-z0-9]/g, "")
              .slice(0, 20);

            const slug = `${base || "marble"}-${nanoid()}`;

            await auth.api.createOrganization({
              body: {
                name: "Personal",
                slug,
                timezone: resolveSignupTimezone({
                  cookieHeader: context?.headers?.get("cookie"),
                  cloudflareTimezone: cloudflareTimezone(context?.request),
                }),
                userId: user.id,
                logo: `https://api.dicebear.com/9.x/glass/svg?seed=${slug}`,
              },
            });

            await createPolarCustomer({ polar: polarClient, env, user });

            const path = context?.path ?? "";
            const method = path.includes("sign-up/email")
              ? "email"
              : path.includes("callback/google")
                ? "google"
                : path.includes("callback/github")
                  ? "github"
                  : "unknown";
            await trackRegistrationCompleted({
              env,
              userId: user.id,
              cookieHeader: context?.headers?.get("cookie"),
              method,
            });
          },
        },
        update: {
          after: async (user) => {
            await updatePolarCustomer({ polar: polarClient, env, user });
          },
        },
        delete: {
          after: async (user) => {
            await deletePolarCustomer({ polar: polarClient, env, user });
          },
        },
      },
    },
    user: {
      deleteUser: {
        enabled: true,
      },
    },
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];
