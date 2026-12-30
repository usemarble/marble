import { Button } from "@marble/ui/components/button";
import { Card, CardContent, CardFooter } from "@marble/ui/components/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogX,
} from "@marble/ui/components/dialog";
import { Input } from "@marble/ui/components/input";
import { cn } from "@marble/ui/lib/utils";
import {
  CheckIcon,
  FileAudioIcon,
  SpinnerIcon,
  VideoCameraIcon,
  XIcon,
} from "@phosphor-icons/react";
import type { ChangeEvent } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaItem, MediaPage } from "../../types";
import { useDropZone, useFileUpload, useUploader } from "./hooks";

// Simple URL validation
const isValidUrl = (url: string): boolean => {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};

export interface MediaUploadCompProps {
  mediaType: "audio" | "video";
  accept?: string;
  maxSize?: number;
  initialFile?: File;
  onUpload: (url: string) => void;
  onCancel: () => void;
  upload: (file: File) => Promise<string>;
  media?: MediaItem[];
  fetchMediaPage?: (
    cursor?: string,
    type?: "audio" | "video"
  ) => Promise<MediaPage>;
  onError?: (error: Error) => void;
}

export const MediaUploadComp = ({
  mediaType,
  accept = `${mediaType}/*`,
  maxSize,
  initialFile,
  onUpload,
  onCancel,
  upload,
  media: providedMedia,
  fetchMediaPage,
  onError,
}: MediaUploadCompProps) => {
  const [showEmbedInput, setShowEmbedInput] = useState(false);
  const [embedUrl, setEmbedUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [isMediaLibraryOpen, setIsMediaLibraryOpen] = useState(false);
  const [media, setMedia] = useState<MediaItem[] | undefined>(providedMedia);
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const mediaSession = useRef(0);

  const { loading, uploadMedia } = useUploader({
    onUpload,
    upload,
    onError,
    mediaType,
    accept,
    maxSize,
  });
  const { handleUploadClick, ref } = useFileUpload();
  const { draggedInside, onDrop, onDragEnter, onDragLeave, onDragOver } =
    useDropZone({
      uploader: uploadMedia,
    });

  useEffect(() => {
    if (!isMediaLibraryOpen || !fetchMediaPage || providedMedia) {
      return;
    }

    let active = true;
    mediaSession.current += 1;
    setIsLoadingMedia(true);
    setIsLoadingMore(false);

    fetchMediaPage(undefined, mediaType)
      .then((page) => {
        if (active) {
          setMedia(page.media);
          setNextCursor(page.nextCursor);
        }
      })
      .catch(() => {
        if (active) {
          setMedia([]);
        }
      })
      .finally(() => {
        if (active) {
          setIsLoadingMedia(false);
        }
      });

    return () => {
      active = false;
      mediaSession.current += 1;
    };
  }, [fetchMediaPage, providedMedia, mediaType, isMediaLibraryOpen]);

  // Load more media handler
  const handleLoadMore = useCallback(async () => {
    if (!fetchMediaPage || !nextCursor || isLoadingMore) {
      return;
    }
    const session = mediaSession.current;
    setIsLoadingMore(true);
    try {
      const page = await fetchMediaPage(nextCursor, mediaType);
      if (session !== mediaSession.current) {
        return;
      }
      setMedia((prev) => [...(prev || []), ...page.media]);
      setNextCursor(page.nextCursor);
    } catch {
      // Ignore errors on load more
    } finally {
      if (session === mediaSession.current) {
        setIsLoadingMore(false);
      }
    }
  }, [fetchMediaPage, nextCursor, isLoadingMore, mediaType]);

  // Update media when providedMedia changes
  useEffect(() => {
    if (providedMedia) {
      setMedia(providedMedia);
    }
  }, [providedMedia]);

  // Auto-upload if initialFile is provided
  const uploadedFile = useRef<File | undefined>(undefined);
  useEffect(() => {
    if (initialFile && uploadedFile.current !== initialFile) {
      uploadedFile.current = initialFile;
      uploadMedia(initialFile);
    }
  }, [initialFile, uploadMedia]);

  const onFileChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (file) {
        uploadMedia(file);
      }
    },
    [uploadMedia]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      onDrop(e);
    },
    [onDrop]
  );

  const handleEmbedUrl = useCallback(
    (url: string) => {
      if (!url) {
        return;
      }

      setUrlError(null);

      if (!isValidUrl(url)) {
        setUrlError("Please enter a valid URL");
        return;
      }

      onUpload(url);
      setEmbedUrl("");
      setShowEmbedInput(false);
    },
    [onUpload]
  );

  const handleMediaSelect = useCallback(
    (url: string) => {
      onUpload(url);
      setIsMediaLibraryOpen(false);
    },
    [onUpload]
  );

  const handleDropzoneClick = useCallback(() => {
    handleUploadClick();
  }, [handleUploadClick]);

  const handleDropzoneKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handleUploadClick();
      }
    },
    [handleUploadClick]
  );

  // Get dropzone text based on drag state
  const getDropzoneText = () => {
    if (draggedInside) {
      return `Drop ${mediaType} here`;
    }
    return "Drag and drop or click to upload";
  };

  const MediaIcon = mediaType === "audio" ? FileAudioIcon : VideoCameraIcon;
  const matchingMedia = media?.filter((item) => item.type === mediaType);

  return (
    <>
      <Card className="col-span-full gap-0 rounded-[20px] border-none bg-surface p-2 pt-0">
        <div className="flex h-10 select-none items-center justify-between gap-2 p-1.5">
          <MediaIcon className="shrink-0 text-muted-foreground" size={18} />
          <span className="font-normal text-muted-foreground text-xs">
            Upload or link {mediaType}
          </span>
        </div>
        <CardContent className="rounded-[12px] bg-background p-4 shadow-xs">
          {/* Dropzone or Uploading state */}
          {loading ? (
            <div className="flex min-h-[260px] flex-1 flex-col items-center justify-center">
              <p className="text-muted-foreground text-sm">
                Uploading {mediaType}...
              </p>
            </div>
          ) : (
            // biome-ignore lint/a11y/useSemanticElements: Dropzone requires div for drag-and-drop functionality
            <div
              aria-label={`Upload ${mediaType} by clicking or dragging and dropping`}
              className={cn(
                "flex min-h-[260px] flex-1 cursor-pointer flex-col items-center justify-center gap-2",
                draggedInside
                  ? "border-primary bg-primary/5"
                  : "border-muted bg-background"
              )}
              onClick={handleDropzoneClick}
              onDragEnter={onDragEnter}
              onDragLeave={onDragLeave}
              onDragOver={onDragOver}
              onDrop={handleDrop}
              onKeyDown={handleDropzoneKeyDown}
              role="button"
              tabIndex={0}
            >
              <p
                className={cn(
                  "text-center font-medium text-sm",
                  draggedInside ? "text-primary" : "text-muted-foreground"
                )}
              >
                {getDropzoneText()}
              </p>
              <input
                accept={accept}
                aria-label={`Upload ${mediaType}`}
                className="sr-only size-0 overflow-hidden opacity-0"
                onChange={onFileChange}
                ref={ref}
                type="file"
              />
            </div>
          )}
        </CardContent>
        <CardFooter className="mt-2 flex items-center justify-between gap-10 rounded-[12px] bg-background p-3 shadow-xs">
          {showEmbedInput ? (
            <div className="flex flex-1 flex-col gap-2">
              <div className="flex items-center gap-2">
                <Input
                  className={cn(
                    "h-8 flex-1 bg-background",
                    urlError && "border-destructive"
                  )}
                  disabled={loading}
                  onChange={({ target }) => {
                    setEmbedUrl(target.value);
                    setUrlError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && embedUrl && !loading) {
                      e.preventDefault();
                      handleEmbedUrl(embedUrl);
                    }
                  }}
                  placeholder={`Paste ${mediaType} file URL`}
                  value={embedUrl}
                />
                <Button
                  aria-label={`Insert ${mediaType} URL`}
                  className="size-8 shrink-0 shadow-none"
                  disabled={!embedUrl || loading}
                  onClick={() => handleEmbedUrl(embedUrl)}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <CheckIcon className="size-4" />
                </Button>
                <Button
                  className="size-8 shrink-0 shadow-none"
                  disabled={loading}
                  onClick={() => {
                    setShowEmbedInput(false);
                    setEmbedUrl("");
                    setUrlError(null);
                  }}
                  size="icon"
                  type="button"
                  variant="outline"
                >
                  <XIcon className="size-4" />
                </Button>
              </div>
              {urlError && (
                <p className="text-destructive text-xs">{urlError}</p>
              )}
            </div>
          ) : (
            // Media and File URL buttons - shown by default
            <div className="flex items-center gap-2">
              {(media !== undefined || fetchMediaPage) && (
                <Button
                  className="shrink-0 text-muted-foreground shadow-none"
                  disabled={loading}
                  onClick={() => setIsMediaLibraryOpen(true)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Media library
                </Button>
              )}
              <Button
                className="shrink-0 text-muted-foreground shadow-none"
                disabled={loading}
                onClick={() => setShowEmbedInput(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                File URL
              </Button>
            </div>
          )}
          <Button
            className="shrink-0 shadow-none"
            disabled={loading}
            onClick={onCancel}
            size="sm"
            type="button"
          >
            Cancel
          </Button>
        </CardFooter>
      </Card>

      {/* Media library dialog */}
      {(media !== undefined || fetchMediaPage) && (
        <Dialog onOpenChange={setIsMediaLibraryOpen} open={isMediaLibraryOpen}>
          <DialogContent
            className="flex max-h-[800px] flex-col overflow-hidden text-clip sm:max-w-4xl"
            variant="card"
          >
            <DialogHeader className="flex-row items-center justify-between px-4 py-2">
              <div className="flex flex-1 items-center gap-2">
                <MediaIcon className="text-muted-foreground" size={20} />
                <DialogTitle className="font-medium text-muted-foreground text-sm">
                  Media library
                </DialogTitle>
              </div>
              <DialogX />
            </DialogHeader>
            <DialogBody className="min-h-[400px] p-4">
              {isLoadingMedia ? (
                <div className="flex min-h-[360px] items-center justify-center">
                  <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                    <SpinnerIcon className="size-6 animate-spin" />
                    <p className="font-medium text-sm">Loading media...</p>
                  </div>
                </div>
              ) : (matchingMedia && matchingMedia.length > 0) || nextCursor ? (
                <div className="flex max-h-[500px] flex-col gap-4 overflow-y-auto">
                  <ul className="m-0 grid w-full list-none grid-cols-[repeat(auto-fill,minmax(8.125rem,1fr))] gap-2.5 p-0">
                    {matchingMedia?.map((item) => (
                      <li
                        className="group relative size-[8.125rem]"
                        key={item.id}
                      >
                        <button
                          className="flex h-full w-full items-center justify-center rounded-lg border border-border bg-background p-1 transition-opacity hover:opacity-80"
                          onClick={() => handleMediaSelect(item.url)}
                          type="button"
                        >
                          <div className="flex h-full w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-md border border-border">
                            {mediaType === "audio" ? (
                              <>
                                <FileAudioIcon className="size-8 text-muted-foreground" />
                                <span className="line-clamp-2 px-2 text-xs">
                                  {item.name}
                                </span>
                              </>
                            ) : (
                              <video
                                className="h-full w-full object-cover"
                                muted
                                preload="metadata"
                                src={`${item.url}#t=0.5`}
                              >
                                <track kind="captions" />
                              </video>
                            )}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                  {nextCursor && (
                    <div className="flex justify-center py-2">
                      <Button
                        aria-busy={isLoadingMore || undefined}
                        disabled={isLoadingMore}
                        onClick={handleLoadMore}
                        type="button"
                        variant="outline"
                      >
                        <span className="grid place-items-center">
                          <span
                            className={cn(
                              "col-start-1 row-start-1",
                              isLoadingMore && "opacity-0"
                            )}
                          >
                            Load More
                          </span>
                          {isLoadingMore && (
                            <SpinnerIcon className="col-start-1 row-start-1 size-4 animate-spin" />
                          )}
                        </span>
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex min-h-[360px] items-center justify-center">
                  <div className="flex flex-col items-center justify-center gap-2 text-muted-foreground">
                    <MediaIcon className="size-8" />
                    <p className="font-medium text-sm">
                      No {mediaType} files yet. Upload a file to get started.
                    </p>
                  </div>
                </div>
              )}
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
};
