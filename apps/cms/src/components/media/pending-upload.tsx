"use client";

import { Badge } from "@marble/ui/components/badge";
import { Button } from "@marble/ui/components/button";
import { Card, CardContent, CardFooter } from "@marble/ui/components/card";
import { TableCell, TableRow } from "@marble/ui/components/table";
import {
  FileAudioIcon,
  FileIcon,
  FileImageIcon,
  FileVideoIcon,
  SpinnerIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { ElementType, ReactNode } from "react";
import type {
  PendingUpload,
  PendingUploadStatus,
} from "@/lib/media/upload-queue";
import type { MediaType } from "@/types/media";
import { getMediaType } from "@/utils/media";
import { formatBytes } from "@/utils/string";

const typeIcons: Record<MediaType, ElementType> = {
  image: FileImageIcon,
  video: FileVideoIcon,
  audio: FileAudioIcon,
  document: FileIcon,
};

const statusLabels: Record<PendingUploadStatus, string> = {
  queued: "Queued",
  uploading: "Uploading",
  failed: "Failed",
};

const statusVariants = {
  queued: "neutral",
  uploading: "info",
  failed: "negative",
} as const;

function PendingUploadIcon({
  upload,
  className,
}: {
  upload: PendingUpload;
  className?: string;
}) {
  const Icon = typeIcons[getMediaType(upload.mimeType)] ?? FileIcon;
  return <Icon className={className} weight="duotone" />;
}

export function PendingUploadStatusBadge({
  status,
}: {
  status: PendingUploadStatus;
}) {
  return (
    <Badge variant={statusVariants[status]}>
      {status === "uploading" && (
        <SpinnerIcon className="animate-spin" data-icon="inline-start" />
      )}
      {statusLabels[status]}
    </Badge>
  );
}

function DismissButton({
  upload,
  onDismiss,
}: {
  upload: PendingUpload;
  onDismiss: (id: string) => void;
}) {
  return (
    <Button
      aria-label={`Dismiss ${upload.name}`}
      className="size-8 shrink-0 p-0"
      onClick={() => onDismiss(upload.id)}
      type="button"
      variant="ghost"
    >
      <XIcon size={16} />
    </Button>
  );
}

function failureReason(upload: PendingUpload) {
  return upload.error ?? "Upload failed.";
}

interface PendingUploadRowProps {
  upload: PendingUpload;
  columnIds: string[];
  cellClassName: (columnId: string) => string;
  onDismiss: (id: string) => void;
}

/**
 * A file in the media table before it has a saved record. It has no
 * checkbox or menu, so it can't be selected, opened or deleted yet.
 */
export function PendingUploadRow({
  upload,
  columnIds,
  cellClassName,
  onDismiss,
}: PendingUploadRowProps) {
  const failed = upload.status === "failed";

  return (
    <TableRow
      aria-busy={failed ? undefined : true}
      className="border-0 bg-background hover:bg-background"
      data-status={upload.status}
      data-testid="pending-upload-row"
    >
      {columnIds.map((columnId) => {
        let content: ReactNode = null;
        switch (columnId) {
          case "file":
            content = (
              <div className="flex min-w-64 items-center gap-3">
                <div className="grid size-11 shrink-0 place-items-center rounded-md bg-muted">
                  <PendingUploadIcon
                    className="size-5 text-muted-foreground"
                    upload={upload}
                  />
                </div>
                <div className="flex min-w-0 max-w-48 flex-col gap-1">
                  <p className="truncate font-medium text-xs">{upload.name}</p>
                  <div className="flex min-w-0 items-center gap-2">
                    <PendingUploadStatusBadge status={upload.status} />
                    {failed && (
                      <p className="truncate text-destructive text-xs">
                        {failureReason(upload)}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            );
            break;
          case "size":
            content = (
              <span className="text-muted-foreground text-xs">
                {formatBytes(upload.size)}
              </span>
            );
            break;
          case "actions":
            // Same right-aligned slot as the media rows' menu button.
            content = (
              <div className="flex justify-end">
                {failed ? (
                  <DismissButton onDismiss={onDismiss} upload={upload} />
                ) : (
                  <span className="size-8" />
                )}
              </div>
            );
            break;
          case "select":
            break;
          default:
            content = <span className="text-muted-foreground text-xs">-</span>;
        }

        return (
          <TableCell className={cellClassName(columnId)} key={columnId}>
            {content}
          </TableCell>
        );
      })}
    </TableRow>
  );
}

interface PendingUploadCardProps {
  upload: PendingUpload;
  onDismiss: (id: string) => void;
}

/** The gallery version of a pending file, shaped like a media card. */
export function PendingUploadCard({
  upload,
  onDismiss,
}: PendingUploadCardProps) {
  const failed = upload.status === "failed";

  return (
    <Card
      aria-busy={failed ? undefined : true}
      className="gap-2.5 overflow-hidden rounded-[20px] border-none bg-surface p-2"
      data-status={upload.status}
      data-testid="pending-upload-card"
    >
      <CardContent className="overflow-hidden rounded-[12px] border-0 bg-background p-0 shadow-xs">
        <div className="relative flex aspect-video items-center justify-center bg-muted">
          <PendingUploadIcon
            className="size-16 text-muted-foreground"
            upload={upload}
          />
          <div className="absolute top-2 left-2">
            <PendingUploadStatusBadge status={upload.status} />
          </div>
        </div>
      </CardContent>
      <CardFooter className="grid w-full grid-cols-[1fr_auto] gap-4 p-0">
        <div className="flex min-w-0 flex-col">
          <p className="line-clamp-1 font-medium text-sm">{upload.name}</p>
          <p
            className={
              failed
                ? "line-clamp-1 text-destructive text-xs"
                : "line-clamp-1 text-muted-foreground text-xs"
            }
          >
            {failed ? failureReason(upload) : formatBytes(upload.size)}
          </p>
        </div>
        {failed && <DismissButton onDismiss={onDismiss} upload={upload} />}
      </CardFooter>
    </Card>
  );
}
