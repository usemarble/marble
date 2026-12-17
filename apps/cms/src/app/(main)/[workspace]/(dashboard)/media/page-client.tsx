"use client";

import { toast } from "@marble/ui/components/sonner";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { DashboardBody } from "@/components/layout/wrapper";
import { MediaDataTable } from "@/components/media/media-data-table";
import { useMediaDropZone } from "@/components/media/media-drop-overlay";
import { PageError } from "@/components/shared/page-error";
import {
  type UploadBatchSummary,
  useMediaUploads,
} from "@/hooks/use-media-uploads";
import { useWorkspaceId } from "@/hooks/use-workspace-id";
import { mergeUploadedMedia } from "@/lib/media/upload-queue";
import { orpc } from "@/lib/orpc";
import { QUERY_KEYS } from "@/lib/queries/keys";
import { useMediaPageFilters } from "@/lib/search-params";
import type { MediaQueryKey } from "@/types/media";
import { toMediaType } from "@/utils/media";
import Loading from "./loading";

function plural(count: number) {
  return `${count} file${count === 1 ? "" : "s"}`;
}

function PageClient() {
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const [{ page, perPage, search, sort, type }] = useMediaPageFilters();
  const normalizedType = toMediaType(type);
  const { data, error, isError, isLoading, isPlaceholderData } = useQuery({
    ...orpc.media.list.queryOptions({
      input: {
        workspaceId: workspaceId ?? "",
        page,
        perPage,
        search: search || null,
        sort,
        type: normalizedType,
      },
    }),
    enabled: !!workspaceId,
    placeholderData: keepPreviousData,
    staleTime: 1000 * 60 * 5,
    gcTime: 1000 * 60 * 30,
  });

  const handleBatchSettled = async ({
    uploaded,
    failed,
  }: UploadBatchSummary) => {
    if (failed === 0) {
      toast.success(`Uploaded ${plural(uploaded)}.`);
    } else if (uploaded === 0) {
      toast.error(`${plural(failed)} failed to upload.`);
    } else {
      toast.warning(`Uploaded ${plural(uploaded)}, ${failed} failed.`);
    }

    // Wait for the library to refetch so finished uploads move straight from
    // local state into the query results without flickering.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.media.list.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.media.editor.key() }),
    ]);
  };

  const uploads = useMediaUploads({
    workspaceId,
    onBatchSettled: handleBatchSettled,
  });
  const drop = useMediaDropZone(uploads.add);

  const queriedMedia = data?.media;
  const mediaItems = useMemo(
    () =>
      mergeUploadedMedia(uploads.uploaded, queriedMedia ?? [], normalizedType),
    [uploads.uploaded, queriedMedia, normalizedType]
  );
  const uploadedIds = useMemo(
    () => new Set(uploads.uploaded.map((item) => item.id)),
    [uploads.uploaded]
  );

  const hasUploads = uploads.pending.length > 0 || uploads.uploaded.length > 0;
  const hasAnyMedia =
    (data?.hasAnyMedia ?? (queriedMedia?.length ?? 0) > 0) || hasUploads;
  const pageCount = data?.pageCount ?? 1;
  // Finished uploads the query hasn't returned yet are shown, so count them in
  // the total too, or the footer reads "Showing 1 of 0" until the refetch.
  const queriedCount = queriedMedia?.length ?? 0;
  const totalCount =
    (data?.totalCount ?? queriedCount) + (mediaItems.length - queriedCount);

  const activeUpload = uploads.pending.find(
    (item) => item.status === "uploading"
  );
  const waiting = uploads.pending.filter(
    (item) => item.status === "queued"
  ).length;
  const statusMessage = activeUpload
    ? `Uploading ${activeUpload.name}${waiting > 0 ? `, ${plural(waiting)} waiting` : ""}.`
    : "";

  const mediaQueryKey: MediaQueryKey = [
    // biome-ignore lint/style/noNonNullAssertion: <>
    ...QUERY_KEYS.MEDIA(workspaceId!),
    { page, perPage, search, type: normalizedType, sort },
  ];

  if (!workspaceId || isLoading) {
    return <Loading />;
  }

  if (isError) {
    return (
      <PageError
        message={
          error instanceof Error ? error.message : "Could not load media."
        }
        title="Unable to load media"
      />
    );
  }

  const isEmpty = !hasAnyMedia;

  return (
    <DashboardBody
      className={
        isEmpty
          ? "grid h-full place-content-center"
          : "flex flex-col gap-8 pt-10 pb-16"
      }
      contentOverlay={drop.overlay}
      onContentDragEnter={drop.onDragEnter}
      size="compact"
    >
      <div aria-atomic="true" aria-live="polite" className="sr-only">
        {statusMessage}
      </div>
      <MediaDataTable
        disabled={isPlaceholderData}
        hasAnyMedia={hasAnyMedia}
        media={mediaItems}
        mediaQueryKey={mediaQueryKey}
        onDeleted={uploads.forget}
        onDismissUpload={uploads.dismiss}
        onUpload={uploads.add}
        pageCount={pageCount}
        pendingUploads={uploads.pending}
        totalCount={totalCount}
        uploadedIds={uploadedIds}
      />
    </DashboardBody>
  );
}

export default PageClient;
