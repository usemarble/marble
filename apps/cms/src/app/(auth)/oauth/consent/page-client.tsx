"use client";

import { Alert02Icon, SecurityCheckIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@marble/ui/components/avatar";
import { Button } from "@marble/ui/components/button";
import { Checkbox } from "@marble/ui/components/checkbox";
import { Label } from "@marble/ui/components/label";
import { RadioGroup, RadioGroupItem } from "@marble/ui/components/radio-group";
import { useQuery } from "@tanstack/react-query";
import { createAuthClient } from "better-auth/client";
import Link from "next/link";
import { useState } from "react";
import { ConnectorIcon } from "@/components/icons/connector";
import MarbleIcon from "@/components/icons/marble";
import { AsyncButton } from "@/components/ui/async-button";
import { env } from "@/env";
import { organization } from "@/lib/auth/client";
import { orpc } from "@/lib/orpc";

// /continue may return this same page as an intermediate redirect.
// Finish /consent before allowing navigation to the client callback.
const consentClient = createAuthClient({
  baseURL: env.NEXT_PUBLIC_API_URL,
  disableDefaultFetchPlugins: true,
});

const READ_SCOPE = "content:read";
const WRITE_SCOPE = "content:write";
const OFFLINE_SCOPE = "offline_access";

const CONNECTIONS_DOCS_URL = "https://docs.marblecms.com/tools/mcp";

interface PublicClient {
  client_name?: string;
  client_uri?: string;
}

interface RedirectResponse {
  url?: string;
}

type PageClientProps =
  | { error: "invalid" | "expired" }
  | {
      error?: undefined;
      clientId: string;
      oauthQuery: string;
      requestedScopes: string[];
      redirectHost: string | null;
      activeWorkspaceId: string | null;
      user: { name: string; email: string; image: string | null };
    };

export default function PageClient(props: PageClientProps) {
  if (props.error) {
    return (
      <Shell>
        <Notice
          message={
            props.error === "expired"
              ? "This sign-in request expired. Go back to the application and connect again."
              : "This sign-in request is incomplete or was changed. Go back to the application and connect again."
          }
          title={
            props.error === "expired"
              ? "Request expired"
              : "Invalid authorization request"
          }
        />
      </Shell>
    );
  }

  return <ConsentForm {...props} />;
}

function ConsentForm({
  clientId,
  oauthQuery,
  requestedScopes,
  redirectHost,
  activeWorkspaceId,
  user,
}: Exclude<PageClientProps, { error: "invalid" | "expired" }>) {
  // A request that names no scope gets the client's registered scopes, which
  // for Marble's clients is everything below.
  const scopes =
    requestedScopes.length > 0
      ? requestedScopes
      : [READ_SCOPE, WRITE_SCOPE, OFFLINE_SCOPE];
  const wantsRead = scopes.includes(READ_SCOPE);
  const wantsWrite = scopes.includes(WRITE_SCOPE);
  const wantsOffline = scopes.includes(OFFLINE_SCOPE);

  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  // Write access is optional only when read access was also requested, so a
  // reduced grant still lets the client do something.
  const [allowWrite, setAllowWrite] = useState(wantsWrite);
  const [pending, setPending] = useState<"authorize" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: client, isPending: loadingClient } = useQuery({
    queryKey: ["oauth-public-client", clientId],
    queryFn: async () => {
      const { data } = await consentClient.$fetch<PublicClient>(
        "/oauth2/public-client",
        { method: "GET", query: { client_id: clientId } }
      );
      return data ?? null;
    },
    staleTime: Number.POSITIVE_INFINITY,
  });

  const {
    data: workspaces,
    isLoading: loadingWorkspaces,
    isError: workspacesFailed,
    isFetching: refetchingWorkspaces,
    refetch: refetchWorkspaces,
  } = useQuery(orpc.workspaces.list.queryOptions());

  const selectedWorkspaceId =
    workspaceId ??
    workspaces?.find((ws) => ws.id === activeWorkspaceId)?.id ??
    workspaces?.[0]?.id ??
    null;
  const selectedWorkspace = workspaces?.find(
    (ws) => ws.id === selectedWorkspaceId
  );

  const appName = client?.client_name?.trim() || "This application";
  const grantedScopes = scopes.filter(
    (scope) => scope !== WRITE_SCOPE || allowWrite || !wantsRead
  );

  async function authorize() {
    if (!selectedWorkspaceId) {
      return;
    }
    setPending("authorize");
    setError(null);
    try {
      // The grant is bound to the session's active workspace, checked again on
      // the server before a code is issued.
      const active = await organization.setActive({
        organizationId: selectedWorkspaceId,
      });
      if (active.error) {
        throw new Error(active.error.message ?? "Could not select workspace");
      }

      const continued = await consentClient.$fetch<RedirectResponse>(
        "/oauth2/continue",
        {
          method: "POST",
          // The checked permissions go along so the server can narrow a
          // grant this app already holds before deciding to skip consent.
          body: {
            postLogin: true,
            oauth_query: oauthQuery,
            scope: grantedScopes.join(" "),
            // The server refuses if this is no longer the active workspace.
            workspaceId: selectedWorkspaceId,
          },
        }
      );
      const next = continued.data?.url;
      if (continued.error || !next) {
        throw new Error(
          continued.error?.message ?? "Could not continue authorization"
        );
      }

      // Better Auth hands the request back here for consent, which this
      // screen has already collected. If the application already holds a
      // grant matching exactly what's checked, it goes straight back to the
      // application instead.
      const nextUrl = new URL(next, window.location.origin);
      if (
        nextUrl.origin === window.location.origin &&
        nextUrl.pathname === "/oauth/consent"
      ) {
        const consented = await consentClient.$fetch<RedirectResponse>(
          "/oauth2/consent",
          {
            method: "POST",
            body: {
              accept: true,
              scope: grantedScopes.join(" "),
              oauth_query: nextUrl.search.slice(1),
              workspaceId: selectedWorkspaceId,
            },
          }
        );
        if (consented.error || !consented.data?.url) {
          throw new Error(
            consented.error?.message ?? "Could not complete authorization"
          );
        }
        window.location.assign(consented.data.url);
        return;
      }

      window.location.assign(nextUrl.toString());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not authorize the request"
      );
      setPending(null);
    }
  }

  async function cancel() {
    setPending("cancel");
    setError(null);
    try {
      const denied = await consentClient.$fetch<RedirectResponse>(
        "/oauth2/consent",
        { method: "POST", body: { accept: false, oauth_query: oauthQuery } }
      );
      if (denied.data?.url) {
        window.location.assign(denied.data.url);
        return;
      }
      setError(denied.error?.message ?? "Could not cancel the request");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not cancel the request"
      );
    }
    setPending(null);
  }

  if (loadingClient) {
    return (
      <Shell>
        <div aria-live="polite" className="flex flex-col items-center gap-4">
          <span className="sr-only">Loading application details</span>
          <div className="h-12 w-36 animate-pulse rounded-xl bg-surface" />
          <div className="h-7 w-3/4 animate-pulse rounded-lg bg-surface" />
          <div className="h-16 w-full animate-pulse rounded-xl bg-surface" />
        </div>
      </Shell>
    );
  }

  if (!loadingWorkspaces && workspaces?.length === 0) {
    return (
      <Shell>
        <Notice
          message="Create a workspace in Marble first, then connect the application again."
          title="You have no workspace yet"
        />
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-col items-center gap-3 text-center">
        <div aria-hidden="true" className="flex items-center">
          <div className="grid size-12 place-items-center rounded-xl border">
            <ConnectorIcon
              clientId={clientId}
              redirectUri={new URLSearchParams(oauthQuery).get("redirect_uri")}
            />
          </div>
          <span className="h-px w-3 bg-border" />
          <span className="grid size-7 place-items-center rounded-full bg-surface text-muted-foreground">
            <HugeiconsIcon icon={SecurityCheckIcon} size={16} />
          </span>
          <span className="h-px w-3 bg-border" />
          <div className="grid size-12 place-items-center [&_svg]:size-12">
            <MarbleIcon />
          </div>
        </div>
        <div className="space-y-1">
          <h1 className="font-semibold text-xl">
            {appName} wants to access Marble
          </h1>
          {client?.client_uri ? (
            <p className="text-muted-foreground text-sm">{client.client_uri}</p>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-3 rounded-xl border p-3">
        <Avatar className="size-8">
          {user.image ? <AvatarImage alt="" src={user.image} /> : null}
          <AvatarFallback>{user.name.charAt(0)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium">{user.name}</p>
          <p className="truncate text-muted-foreground">{user.email}</p>
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="font-medium text-sm">Workspace</h2>
        {loadingWorkspaces ? (
          <p className="text-muted-foreground text-sm">Loading workspaces…</p>
        ) : workspacesFailed ? (
          <div className="flex items-center justify-between gap-3 rounded-xl border p-3">
            <p className="text-destructive text-sm" role="alert">
              Couldn&apos;t load your workspaces.
            </p>
            <Button
              disabled={refetchingWorkspaces}
              onClick={() => refetchWorkspaces()}
              size="sm"
              variant="outline"
            >
              Try again
            </Button>
          </div>
        ) : (
          <RadioGroup
            onValueChange={(value) => setWorkspaceId(String(value))}
            value={selectedWorkspaceId ?? ""}
          >
            {workspaces?.map((ws) => (
              <Label
                className="flex cursor-pointer items-center gap-3 rounded-xl border p-3 font-normal has-data-checked:border-primary"
                key={ws.id}
              >
                <RadioGroupItem value={ws.id} />
                <span className="truncate">{ws.name}</span>
              </Label>
            ))}
          </RadioGroup>
        )}
        <p className="text-muted-foreground text-xs">
          {appName} will act on your behalf in this workspace only.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-medium text-sm">{appName} will be able to</h2>
        <ul className="space-y-3 text-sm">
          {wantsRead || wantsWrite ? (
            <li className="flex gap-3">
              <Checkbox checked disabled />
              <span>
                Read posts, including drafts, and authors, categories, tags,
                media and custom fields
              </span>
            </li>
          ) : null}
          {wantsWrite ? (
            <li>
              <Label className="flex cursor-pointer gap-3 font-normal">
                <Checkbox
                  checked={allowWrite || !wantsRead}
                  disabled={!wantsRead}
                  onCheckedChange={(checked) => setAllowWrite(checked === true)}
                />
                <span>Create, edit and delete content, and upload media</span>
              </Label>
            </li>
          ) : null}
          {wantsOffline ? (
            <li className="flex gap-3">
              <Checkbox checked disabled />
              <span>Stay connected until you revoke access</span>
            </li>
          ) : null}
        </ul>
      </section>

      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <AsyncButton
          disabled={pending !== null}
          isLoading={pending === "cancel"}
          onClick={cancel}
          variant="outline"
        >
          Cancel
        </AsyncButton>
        <AsyncButton
          disabled={pending !== null || !selectedWorkspace}
          isLoading={pending === "authorize"}
          onClick={authorize}
        >
          Authorize
        </AsyncButton>
      </div>

      <p className="text-center text-muted-foreground text-xs">
        {redirectHost ? (
          <>
            You&apos;ll return to{" "}
            <span className="font-medium">{redirectHost}</span>.{" "}
          </>
        ) : null}
        You can revoke access anytime in your workspace settings under
        Connections.{" "}
        <Link
          className="underline underline-offset-2 hover:text-primary"
          href={CONNECTIONS_DOCS_URL}
          target="_blank"
        >
          Learn more
        </Link>
      </p>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <div className="flex w-full max-w-md flex-col gap-6">{children}</div>
    </main>
  );
}

function Notice({ title, message }: { title: string; message: string }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <MarbleIcon />
      <HugeiconsIcon
        className="text-destructive"
        icon={Alert02Icon}
        size={24}
      />
      <h1 className="font-semibold text-lg">{title}</h1>
      <p className="text-muted-foreground text-sm">{message}</p>
    </div>
  );
}
