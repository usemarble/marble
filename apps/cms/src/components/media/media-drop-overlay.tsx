"use client";

import { toast } from "@marble/ui/components/sonner";
import { UploadIcon } from "@phosphor-icons/react";
import { type DragEvent, useEffect, useState } from "react";
import { ALLOWED_MIME_TYPES, MAX_MEDIA_FILE_SIZE } from "@/lib/constants";

const ALLOWED_TYPES = new Set<string>(ALLOWED_MIME_TYPES);

function carriesFiles(dataTransfer: DataTransfer | null) {
  return dataTransfer?.types.includes("Files") ?? false;
}

/**
 * Keeps the files the media library can take, and shows one toast for each
 * file it leaves out, so a bad file in a batch doesn't stop the rest.
 */
function acceptedFiles(list: FileList) {
  const files: File[] = [];
  for (const file of Array.from(list)) {
    if (!ALLOWED_TYPES.has(file.type)) {
      toast.error(`File "${file.name}" is not a supported file type.`);
    } else if (file.size > MAX_MEDIA_FILE_SIZE) {
      toast.error(
        `File "${file.name}" exceeds the maximum size of ${MAX_MEDIA_FILE_SIZE / (1024 * 1024)} MB.`
      );
    } else {
      files.push(file);
    }
  }
  return files;
}

interface MediaDropOverlayProps {
  onDrop: (files: File[]) => void;
  onLeave: () => void;
}

/**
 * Covers the media content area while files are dragged over it, and takes
 * the drop. It sits inside the content wrapper, so the sidebar and header
 * stay uncovered.
 */
function MediaDropOverlay({ onDrop, onLeave }: MediaDropOverlayProps) {
  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 z-40 [&_*]:pointer-events-none"
      data-testid="media-drop-overlay"
      onDragLeave={onLeave}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDrop(acceptedFiles(event.dataTransfer.files));
      }}
    >
      {/* The outer layer spans the whole content area and only takes the drag.
          The visible zone is pinned under the 3rem header and sized to the
          window, so on a long list its border stays on screen. */}
      <div className="sticky top-12 flex h-[calc(100svh-3rem)] max-h-full flex-col items-center justify-center gap-3 rounded-[20px] border-2 border-primary border-dashed bg-background/90 backdrop-blur-sm">
        <span className="flex size-11 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <UploadIcon className="size-5" />
        </span>
        <p className="font-medium text-sm">
          Drop files to upload to your media
        </p>
        <p className="text-muted-foreground text-xs">
          Images, videos and audio up to {MAX_MEDIA_FILE_SIZE / (1024 * 1024)}{" "}
          MB each
        </p>
      </div>
    </div>
  );
}

/**
 * Drag and drop for the media library, scoped to the content area. Pass
 * `onDragEnter` to the content wrapper and render `overlay` inside it.
 * A file dropped anywhere else on the page is refused, instead of the
 * browser opening it and leaving the dashboard.
 */
export function useMediaDropZone(onUpload: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const refuseStrayDrag = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "none";
      }
    };
    const clear = (event: globalThis.DragEvent) => {
      refuseStrayDrag(event);
      setDragging(false);
    };

    window.addEventListener("dragover", refuseStrayDrag);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener("dragover", refuseStrayDrag);
      window.removeEventListener("drop", clear);
    };
  }, []);

  const onDragEnter = (event: DragEvent<HTMLElement>) => {
    if (carriesFiles(event.dataTransfer)) {
      setDragging(true);
    }
  };

  const overlay = dragging ? (
    <MediaDropOverlay
      onDrop={(files) => {
        setDragging(false);
        if (files.length > 0) {
          onUpload(files);
        }
      }}
      onLeave={() => setDragging(false)}
    />
  ) : null;

  return { onDragEnter, overlay };
}
