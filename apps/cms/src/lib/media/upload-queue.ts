import axios from "axios";
import type { Media, MediaType } from "@/types/media";

/** Where a picked or dropped file is on its way into the library. */
export type PendingUploadStatus = "queued" | "uploading" | "failed";

/** A file shown in the library before it has a saved media record. */
export interface PendingUpload {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  status: PendingUploadStatus;
  /** Why the upload failed, short enough for one line. */
  error?: string;
}

const MAX_REASON_LENGTH = 80;

/**
 * Turns an upload error into a short reason for a failed row. Long server
 * messages are cut to their first sentence so the row stays on one line.
 */
export function uploadFailureReason(error: unknown) {
  if (axios.isAxiosError(error) && !error.response) {
    return "Lost connection. Try again.";
  }

  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "Upload failed.";

  const [firstSentence = message] = message.split(/(?<=\.)\s/);
  return firstSentence.length > MAX_REASON_LENGTH
    ? `${firstSentence.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…`
    : firstSentence;
}

/**
 * The library's items with this session's finished uploads in front, leaving
 * out any upload the media query already returned, so a refetch while a batch
 * runs never shows the same file twice. Finished uploads that don't match the
 * current type filter stay hidden.
 */
export function mergeUploadedMedia(
  uploaded: readonly Media[],
  media: Media[],
  type?: MediaType
): Media[] {
  const listed = new Set(media.map((item) => item.id));
  const fresh = uploaded.filter(
    (item) => !listed.has(item.id) && (!type || item.type === type)
  );
  return fresh.length > 0 ? [...fresh, ...media] : media;
}
