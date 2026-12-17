import { useCallback, useEffect, useRef, useState } from "react";
import { uploadFile } from "@/lib/media/upload";
import {
  type PendingUpload,
  uploadFailureReason,
} from "@/lib/media/upload-queue";
import type { Media } from "@/types/media";

export interface UploadBatchSummary {
  uploaded: number;
  failed: number;
}

interface UseMediaUploadsOptions {
  workspaceId: string | null | undefined;
  /**
   * Runs once the queue is empty. Refetch the library here: the finished
   * uploads are dropped from local state once it resolves.
   */
  onBatchSettled?: (summary: UploadBatchSummary) => unknown;
}

/**
 * Uploads files to the media library one at a time. Each file shows as
 * Queued until its turn, Uploading while it sends and Failed with a reason
 * if it doesn't make it. A finished file leaves `pending` and joins
 * `uploaded` as its saved media record, in the order the files finished.
 * Files added while a batch runs join the end of the same queue.
 */
export function useMediaUploads({
  workspaceId,
  onBatchSettled,
}: UseMediaUploadsOptions) {
  const [pending, setPending] = useState<PendingUpload[]>([]);
  const [uploaded, setUploaded] = useState<Media[]>([]);

  const queue = useRef<Array<{ id: string; file: File }>>([]);
  const running = useRef(false);
  const workspaceIdRef = useRef(workspaceId);
  const onBatchSettledRef = useRef(onBatchSettled);

  useEffect(() => {
    workspaceIdRef.current = workspaceId;
    onBatchSettledRef.current = onBatchSettled;
  });

  const updatePending = useCallback(
    (id: string, patch: Partial<PendingUpload>) =>
      setPending((previous) =>
        previous.map((item) => (item.id === id ? { ...item, ...patch } : item))
      ),
    []
  );

  const run = useCallback(async () => {
    if (running.current) {
      return;
    }
    running.current = true;

    const batchIds = new Set<string>();
    const summary: UploadBatchSummary = { uploaded: 0, failed: 0 };

    let next = queue.current.shift();
    while (next) {
      const { id, file } = next;
      updatePending(id, { status: "uploading" });

      try {
        const media = await uploadFile({
          file,
          type: "media",
          workspaceId: workspaceIdRef.current ?? "",
        });
        batchIds.add(media.id);
        setUploaded((previous) => [
          ...previous.filter((item) => item.id !== media.id),
          media,
        ]);
        setPending((previous) => previous.filter((item) => item.id !== id));
        summary.uploaded += 1;
      } catch (error) {
        updatePending(id, {
          status: "failed",
          error: uploadFailureReason(error),
        });
        summary.failed += 1;
      }

      next = queue.current.shift();
    }

    running.current = false;

    try {
      await onBatchSettledRef.current?.(summary);
    } finally {
      // The library query has these now (or they don't match its filters),
      // so the local copies can go.
      setUploaded((previous) =>
        previous.filter((item) => !batchIds.has(item.id))
      );
    }
  }, [updatePending]);

  /** Shows the files as Queued right away and starts uploading them. */
  const add = useCallback(
    (files: readonly File[]) => {
      if (files.length === 0) {
        return;
      }

      const added = files.map((file) => ({ id: crypto.randomUUID(), file }));
      setPending((previous) => [
        ...previous,
        ...added.map(
          ({ id, file }): PendingUpload => ({
            id,
            name: file.name,
            size: file.size,
            mimeType: file.type,
            status: "queued",
          })
        ),
      ]);
      queue.current.push(...added);
      run();
    },
    [run]
  );

  /** Takes a failed file off the list. */
  const dismiss = useCallback((id: string) => {
    setPending((previous) =>
      previous.filter((item) => item.id !== id || item.status !== "failed")
    );
  }, []);

  /** Drops finished uploads that were deleted before the library refetched. */
  const forget = useCallback((ids: readonly string[]) => {
    const removed = new Set(ids);
    setUploaded((previous) => previous.filter((item) => !removed.has(item.id)));
  }, []);

  const isUploading = pending.some(
    (item) => item.status === "queued" || item.status === "uploading"
  );

  return { add, dismiss, forget, isUploading, pending, uploaded };
}
