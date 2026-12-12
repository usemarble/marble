"use client";

import { Alert02Icon, Link02Icon } from "@hugeicons/core-free-icons";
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
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@marble/ui/components/avatar";
import { Badge } from "@marble/ui/components/badge";
import { Button } from "@marble/ui/components/button";
import { toast } from "@marble/ui/components/sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { useState } from "react";
import { DashboardBody } from "@/components/layout/wrapper";
import { PageError } from "@/components/shared/page-error";
import { AsyncButton } from "@/components/ui/async-button";
import { useWorkspaceId } from "@/hooks/use-workspace-id";
import { orpc } from "@/lib/orpc";
import Loading from "./loading";

type Connection = RouterOutputs["connections"]["list"][number];

const SCOPE_LABELS: Record<string, string> = {
  "content:read": "Read content",
  "content:write": "Edit content",
  offline_access: "Stays connected",
};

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
        <div className="flex max-w-80 flex-col items-center gap-4 text-center">
          <HugeiconsIcon className="size-16" icon={Link02Icon} />
          <div className="flex flex-col gap-2">
            <p className="font-medium">No connected applications</p>
            <p className="text-muted-foreground text-sm">
              When you connect Claude, ChatGPT, Codex or another MCP client to
              Marble by signing in, it shows up here.
            </p>
          </div>
        </div>
      </DashboardBody>
    );
  }

  return (
    <DashboardBody className="flex flex-col gap-6 pt-10 pb-16" size="compact">
      <div className="space-y-1">
        <h1 className="font-medium text-lg">Connections</h1>
        <p className="text-muted-foreground text-sm">
          Applications that can use Marble on someone&apos;s behalf in this
          workspace. Revoking stops their access right away.
        </p>
      </div>

      <ul className="divide-y rounded-xl border">
        {connections.map((connection) => (
          <li className="flex items-center gap-4 p-4" key={connection.id}>
            <Avatar className="size-9 rounded-lg">
              {connection.application.icon ? (
                <AvatarImage alt="" src={connection.application.icon} />
              ) : null}
              <AvatarFallback className="rounded-lg">
                {connection.application.name.charAt(0)}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="truncate font-medium text-sm">
                {connection.application.name}
              </p>
              <p className="truncate text-muted-foreground text-xs">
                {connection.isMine
                  ? "Connected by you"
                  : `Connected by ${connection.connectedBy.name}`}{" "}
                on {format(connection.authorizedAt, "MMM d, yyyy")}
              </p>
              <div className="flex flex-wrap gap-1">
                {connection.scopes.map((scope) => (
                  <Badge key={scope} variant="outline">
                    {SCOPE_LABELS[scope] ?? scope}
                  </Badge>
                ))}
              </div>
            </div>
            <Button
              onClick={() => setRevoking(connection)}
              size="sm"
              variant="outline"
            >
              Revoke
            </Button>
          </li>
        ))}
      </ul>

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
              It loses access to this workspace immediately. Connecting again
              needs a new sign-in and approval.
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
