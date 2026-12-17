"use client";

import { toast } from "@marble/ui/components/sonner";
import { UploadIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { ALLOWED_MIME_TYPES, MAX_MEDIA_FILE_SIZE } from "@/lib/constants";

const ALLOWED_TYPES = new Set<string>(ALLOWED_MIME_TYPES);

function carriesFiles(event: DragEvent) {
  return event.dataTransfer?.types.includes("Files") ?? false;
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
  disabled?: boolean;
  onUpload: (files: File[]) => void;
}

/**
 * Lets people drop files anywhere on the media page. Dragging files into the
 * window shows a full-page drop target, and dropping uploads them.
 */
export function MediaDropOverlay({
  disabled = false,
  onUpload,
}: MediaDropOverlayProps) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (disabled) {
      setDragging(false);
      return;
    }

    const handleDragEnter = (event: DragEvent) => {
      if (carriesFiles(event)) {
        setDragging(true);
      }
    };

    window.addEventListener("dragenter", handleDragEnter);
    return () => window.removeEventListener("dragenter", handleDragEnter);
  }, [disabled]);

  if (!dragging) {
    return null;
  }

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 border-2 border-primary border-dashed bg-background/90 backdrop-blur-sm [&>*]:pointer-events-none"
      onDragLeave={() => setDragging(false)}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const files = acceptedFiles(event.dataTransfer.files);
        if (files.length > 0) {
          onUpload(files);
        }
      }}
    >
      <span className="flex size-11 items-center justify-center rounded-xl bg-primary text-primary-foreground">
        <UploadIcon className="size-5" />
      </span>
      <p className="font-medium text-sm">Drop files to upload to your media</p>
      <p className="text-muted-foreground text-xs">
        Images, videos and audio up to {MAX_MEDIA_FILE_SIZE / (1024 * 1024)} MB
        each
      </p>
    </div>
  );
}
