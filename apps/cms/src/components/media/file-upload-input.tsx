"use client";

import { Button } from "@marble/ui/components/button";
import { toast } from "@marble/ui/components/sonner";
import { PlusIcon, UploadIcon } from "@phosphor-icons/react";
import { useId, useRef } from "react";
import { ALLOWED_MIME_TYPES, MAX_MEDIA_FILE_SIZE } from "@/lib/constants";

interface FileUploadInputProps {
  onUpload?: (files: File[]) => void;
  isUploading?: boolean;
  accept?: string;
  multiple?: boolean;
  variant?: "default" | "icon";
  size?: React.ComponentProps<typeof Button>["size"];
  className?: string;
  children?: React.ReactNode;
  maxSize?: number;
}

export function FileUploadInput({
  onUpload,
  isUploading: isUploadingProp = false,
  accept = ALLOWED_MIME_TYPES.join(","),
  multiple = true,
  variant = "default",
  size = "sm",
  className,
  children,
  maxSize = MAX_MEDIA_FILE_SIZE,
}: FileUploadInputProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(e.target.files ?? []);
    // Reset first so picking the same files again still fires onChange.
    e.target.value = "";
    if (selected.length === 0) {
      return;
    }

    // Skip only the files that are too large, so one oversized file doesn't
    // block the rest of a multi-file selection.
    const files: File[] = [];
    for (const file of selected) {
      if (file.size > maxSize) {
        toast.error(
          `File "${file.name}" exceeds the maximum size of ${maxSize / (1024 * 1024)} MB.`
        );
      } else {
        files.push(file);
      }
    }

    if (files.length > 0) {
      onUpload?.(files);
    }
  }

  return (
    <>
      <input
        accept={accept}
        aria-label="Upload File(s)"
        className="hidden"
        disabled={isUploadingProp}
        id={inputId}
        multiple={multiple}
        onChange={handleFileUpload}
        ref={inputRef}
        type="file"
      />
      <Button
        aria-busy={isUploadingProp ? "true" : "false"}
        aria-disabled={isUploadingProp ? "true" : "false"}
        className={className}
        disabled={isUploadingProp}
        onClick={() => {
          inputRef.current?.click();
        }}
        size={size}
        type="button"
      >
        {children || (
          <>
            {variant === "icon" ? (
              <PlusIcon className="size-4" />
            ) : (
              <UploadIcon size={16} />
            )}
            <span>{variant === "icon" ? "Upload" : "Upload File(s)"}</span>
          </>
        )}
      </Button>
    </>
  );
}
