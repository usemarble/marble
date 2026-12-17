"use client";

import { Image02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Skeleton } from "@marble/ui/components/skeleton";
import { PlusIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { DeleteMediaModal } from "@/components/media/delete-modal";
import { MediaCard } from "@/components/media/media-card";
import { useMediaActions } from "@/hooks/use-media-actions";
import type { PendingUpload } from "@/lib/media/upload-queue";
import type { Media, MediaQueryKey, MediaType } from "@/types/media";
import { getEmptyStateMessage } from "@/utils/media";
import { FileUploadInput } from "./file-upload-input";
import { PendingUploadCard } from "./pending-upload";

interface MediaEmptyStateProps {
  isUploading?: boolean;
  message: string;
  onUpload?: (files: File[]) => void;
}

export function MediaEmptyState({
  isUploading = false,
  message,
  onUpload,
}: MediaEmptyStateProps) {
  return (
    <div className="flex max-w-80 flex-col items-center gap-4">
      <div>
        <HugeiconsIcon className="size-16" icon={Image02Icon} />
      </div>
      <div className="flex flex-col items-center gap-4 text-center">
        <p className="text-muted-foreground text-sm">{message}</p>
        {onUpload && (
          <FileUploadInput
            isUploading={isUploading}
            onUpload={onUpload}
            size="default"
            variant="icon"
          >
            <PlusIcon className="size-4" />
            <span>Upload Media</span>
          </FileUploadInput>
        )}
      </div>
    </div>
  );
}

interface MediaGalleryProps {
  media: Media[];
  hasNextPage?: boolean;
  onLoadMore?: () => void;
  isFetchingNextPage?: boolean;
  isFetching?: boolean;
  type?: MediaType;
  selectedItems: Set<string>;
  onSelectItem: (items: Set<string>) => void;
  hasAnyMedia: boolean;
  showDeleteModal: boolean;
  setShowDeleteModal: (show: boolean) => void;
  mediaToDelete: Media[];
  setMediaToDelete: (items: Media[]) => void;
  mediaQueryKey: MediaQueryKey;
  onUpload?: (files: File[]) => void;
  isUploading?: boolean;
  /** Files still uploading or that failed, shown after `uploadedIds`. */
  pendingUploads?: PendingUpload[];
  /** Media in `media` that finished uploading in this session, listed first. */
  uploadedIds?: ReadonlySet<string>;
  onDismissUpload?: (id: string) => void;
}

const NO_UPLOADS: PendingUpload[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

export function MediaGallery({
  media,
  hasNextPage,
  onLoadMore,
  isFetchingNextPage,
  isFetching,
  type,
  selectedItems,
  onSelectItem,
  hasAnyMedia,
  showDeleteModal,
  setShowDeleteModal,
  mediaToDelete,
  setMediaToDelete,
  mediaQueryKey,
  onUpload,
  isUploading = false,
  pendingUploads = NO_UPLOADS,
  uploadedIds = NO_IDS,
  onDismissUpload,
}: MediaGalleryProps) {
  const { handleDeleteComplete, handleBulkDeleteComplete } =
    useMediaActions(mediaQueryKey);

  const onDeleteComplete = (ids: string[]) => {
    if (ids.length === 1 && ids[0]) {
      handleDeleteComplete(ids[0]);
    } else {
      handleBulkDeleteComplete(ids);
    }
    // Remove deleted items from selection
    const newSelectedItems = new Set(selectedItems);
    for (const id of ids) {
      newSelectedItems.delete(id);
    }
    onSelectItem(newSelectedItems);
  };

  const handleSelectItem = (id: string) => {
    const newSet = new Set(selectedItems);
    if (newSet.has(id)) {
      newSet.delete(id);
    } else {
      newSet.add(id);
    }
    onSelectItem(newSet);
  };

  // Open delete modal for single item (from card dropdown)
  const handleDeleteSingle = (item: Media) => {
    setMediaToDelete([item]);
    setShowDeleteModal(true);
  };

  // Open delete modal for selected items (from bulk action)
  const handleDeleteSelected = () => {
    const itemsToDelete = media.filter((item) => selectedItems.has(item.id));
    setMediaToDelete(itemsToDelete);
    setShowDeleteModal(true);
  };

  const isRefetching =
    isFetching &&
    !isFetchingNextPage &&
    media.length > 0 &&
    pendingUploads.length === 0;

  // Finished uploads lead the list, so pending cards sit right under them and
  // each one turns into its saved card in place.
  let leadingUploadedCount = 0;
  while (
    leadingUploadedCount < media.length &&
    uploadedIds.has(media[leadingUploadedCount]?.id ?? "")
  ) {
    leadingUploadedCount += 1;
  }

  const renderMediaItem = (item: Media) => (
    <motion.li
      animate="visible"
      exit="exit"
      initial="hidden"
      key={item.id}
      layout
      layoutId={item.id}
      variants={itemVariants}
    >
      <MediaCard
        isSelected={selectedItems.has(item.id)}
        media={item}
        onDelete={() => handleDeleteSingle(item)}
        onSelect={() => handleSelectItem(item.id)}
      />
    </motion.li>
  );

  const renderSkeletonCard = (index: number, keyPrefix: string) => (
    <li className="space-y-2.5 rounded-[20px]" key={`${keyPrefix}-${index}`}>
      <Skeleton className="aspect-video w-full rounded-[12px]" />
      <div className="flex items-start gap-3">
        <Skeleton className="size-6 shrink-0 rounded" />
        <div className="flex flex-1 flex-col gap-1">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/2" />
        </div>
      </div>
    </li>
  );

  return (
    <>
      <div className="relative h-full min-h-[50vh]">
        {isRefetching ? (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4">
            {Array.from({ length: 10 }).map((_, index) =>
              renderSkeletonCard(index, "refetch-skeleton")
            )}
          </ul>
        ) : media.length === 0 &&
          pendingUploads.length === 0 &&
          !hasAnyMedia ? (
          <div className="grid h-full place-content-center">
            <MediaEmptyState
              isUploading={isUploading}
              message={getEmptyStateMessage(type, hasAnyMedia)}
              onUpload={onUpload}
            />
          </div>
        ) : media.length === 0 && pendingUploads.length === 0 ? (
          <motion.div
            animate={{ opacity: 1 }}
            className="py-8 text-center"
            initial={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
          >
            <p className="text-muted-foreground text-sm">
              {getEmptyStateMessage(type, hasAnyMedia)}
            </p>
          </motion.div>
        ) : (
          <motion.ul
            animate="visible"
            className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-4"
            initial="hidden"
            variants={containerVariants}
          >
            <AnimatePresence mode="popLayout">
              {media.slice(0, leadingUploadedCount).map(renderMediaItem)}
              {pendingUploads.map((upload) => (
                <motion.li
                  animate="visible"
                  exit="exit"
                  initial="hidden"
                  key={upload.id}
                  layout
                  variants={itemVariants}
                >
                  <PendingUploadCard
                    onDismiss={(id) => onDismissUpload?.(id)}
                    upload={upload}
                  />
                </motion.li>
              ))}
              {media.slice(leadingUploadedCount).map(renderMediaItem)}
              {isFetchingNextPage &&
                Array.from({ length: 10 }).map((_, index) =>
                  renderSkeletonCard(index, "pagination-skeleton")
                )}
            </AnimatePresence>
          </motion.ul>
        )}
      </div>

      {hasNextPage && (
        <motion.div
          className="h-1"
          onViewportEnter={() => {
            if (!isFetchingNextPage) {
              onLoadMore?.();
            }
          }}
        />
      )}

      <DeleteMediaModal
        isOpen={showDeleteModal}
        mediaToDelete={mediaToDelete}
        onDeleteComplete={onDeleteComplete}
        setIsOpen={setShowDeleteModal}
      />
    </>
  );
}

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1,
      delayChildren: 0.2,
    },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 10, filter: "blur(4px)" },
  visible: {
    opacity: 1,
    y: 0,
    filter: "blur(0px)",
    transition: { duration: 0.3, ease: "easeIn" as const },
  },
  exit: {
    opacity: 0,
    y: -10,
    filter: "blur(4px)",
    transition: { duration: 0.2 },
  },
};
