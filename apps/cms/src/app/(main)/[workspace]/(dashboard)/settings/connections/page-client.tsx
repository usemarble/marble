"use client";

import {
  Alert02Icon,
  ArrowDown01Icon,
  ArrowUpRight01Icon,
  BlockGameIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { RouterOutputs } from "@marble/api/routers";
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogX,
} from "@marble/ui/components/alert-dialog";
import { Button, buttonVariants } from "@marble/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@marble/ui/components/collapsible";
import { toast } from "@marble/ui/components/sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useState } from "react";
import { ConnectorIcon } from "@/components/icons/connector";
import { DashboardBody } from "@/components/layout/wrapper";
import { SettingsSection } from "@/components/settings/section";
import { PageError } from "@/components/shared/page-error";
import { AsyncButton } from "@/components/ui/async-button";
import { useWorkspaceId } from "@/hooks/use-workspace-id";
import { orpc } from "@/lib/orpc";
import Loading from "./loading";

type Connection = RouterOutputs["connections"]["list"][number];

const GUIDE = "https://docs.marblecms.com/tools/mcp";

function ConnectionRow({
  connection,
  onRevoke,
}: {
  connection: Connection;
  onRevoke: () => void;
}) {
  const { application, scopes, connectedBy, isMine, authorizedAt } = connection;
  const write = scopes.includes("content:write");
  const read = write || scopes.includes("content:read");
  const access = write
    ? "Read and write"
    : read
      ? "Read only"
      : "No content access";
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-3 px-4 py-3.5 text-left text-sm outline-none hover:bg-surface/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-background [&_svg]:size-6">
            <ConnectorIcon origin={application.origin} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">
              {application.name}
            </span>
            <span className="block truncate text-muted-foreground text-xs">
              Connected by {isMine ? "you" : connectedBy.name}
            </span>
          </span>
          <span className="text-muted-foreground text-xs sm:text-sm">
            {access}
          </span>
          <HugeiconsIcon
            className="shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-180"
            icon={ArrowDown01Icon}
            size={16}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="px-4 pb-4 sm:pl-17">
          <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 border-t border-dashed pt-4 text-[13px]">
            <dt className="text-muted-foreground">Account</dt>
            <dd className="break-all">{connectedBy.email}</dd>
            <dt className="text-muted-foreground">Connected</dt>
            <dd>{format(authorizedAt, "MMMM d, yyyy")}</dd>
            <dt className="text-muted-foreground">Permissions</dt>
            <dd>
              {write
                ? "Read, create, edit and delete content, including drafts. Upload media."
                : read
                  ? "Read content, including drafts."
                  : "No content access."}
            </dd>
            <dt className="text-muted-foreground">Session</dt>
            <dd>
              {scopes.includes("offline_access")
                ? "Can refresh access without signing in again."
                : "Requires sign-in when access expires."}
            </dd>
          </dl>
          <Button
            className="mt-4 text-destructive"
            onClick={onRevoke}
            size="sm"
            variant="outline"
          >
            Revoke access
          </Button>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function PageClient() {
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [revoking, setRevoking] = useState<Connection | null>(null);

  const {
    data: connections,
    isLoading,
    error,
  } = useQuery(
    orpc.connections.list.queryOptions({
      input: { workspaceId: workspaceId ?? "" },
      enabled: !!workspaceId,
    })
  );

  const { mutate: revoke, isPending } = useMutation({
    ...orpc.connections.revoke.mutationOptions(),
    onSuccess: () => {
      toast.success("Access revoked");
      setRevoking(null);
      if (workspaceId) {
        queryClient.invalidateQueries({
          queryKey: orpc.connections.key({ input: { workspaceId } }),
        });
      }
    },
    onError: (err) => {
      toast.error(err.message);
    },
  });

  if (!workspaceId || isLoading) {
    return <Loading />;
  }

  if (error) {
    return (
      <PageError message={error.message} title="Unable to load connections" />
    );
  }

  if (!connections?.length) {
    return (
      <DashboardBody
        className="grid h-full place-content-center"
        size="compact"
      >
        <div className="flex max-w-xs flex-col items-center gap-4 text-center">
          <div className="grid size-16 place-items-center rounded-2xl bg-surface">
            <HugeiconsIcon icon={BlockGameIcon} size={36} strokeWidth={1.5} />
          </div>
          <div className="space-y-1.5">
            <h2 className="font-medium">No connections yet</h2>
            <p className="text-pretty text-muted-foreground text-sm">
              Connect an app like Claude or Codex to work with content in this
              workspace.
            </p>
          </div>
          <a
            className={buttonVariants({ variant: "outline", size: "sm" })}
            href={GUIDE}
            rel="noreferrer"
            target="_blank"
          >
            How to connect an app <HugeiconsIcon icon={ArrowUpRight01Icon} />
          </a>
        </div>
      </DashboardBody>
    );
  }

  return (
    <DashboardBody size="compact">
      <SettingsSection
        description="Select an app to review its permissions or revoke access to this workspace."
        title="Connected apps"
      >
        <ul className="divide-y overflow-hidden rounded-[15px] border bg-background">
          {connections.map((connection) => (
            <ConnectionRow
              connection={connection}
              key={connection.id}
              onRevoke={() => setRevoking(connection)}
            />
          ))}
        </ul>
      </SettingsSection>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setRevoking(null);
          }
        }}
        open={revoking !== null}
      >
        <AlertDialogContent variant="card">
          <AlertDialogHeader className="flex-row items-center justify-between px-4 py-2">
            <div className="flex flex-1 items-center gap-2">
              <HugeiconsIcon
                className="text-destructive"
                icon={Alert02Icon}
                size={18}
                strokeWidth={2}
              />
              <AlertDialogTitle className="font-medium text-muted-foreground text-sm">
                Revoke {revoking?.application.name}?
              </AlertDialogTitle>
            </div>
            <AlertDialogX />
          </AlertDialogHeader>
          <AlertDialogBody>
            <AlertDialogDescription className="text-balance">
              This app will immediately lose access to this workspace for{" "}
              {revoking?.isMine ? "your account" : revoking?.connectedBy.name}.
              Reconnecting requires approval.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel className="min-w-20" size="sm">
                Cancel
              </AlertDialogCancel>
              <AsyncButton
                className="min-w-20"
                isLoading={isPending}
                onClick={() => {
                  if (revoking && workspaceId) {
                    revoke({ workspaceId, id: revoking.id });
                  }
                }}
                size="sm"
                variant="destructive"
              >
                Revoke
              </AsyncButton>
            </AlertDialogFooter>
          </AlertDialogBody>
        </AlertDialogContent>
      </AlertDialog>
    </DashboardBody>
  );
}

export default PageClient;
