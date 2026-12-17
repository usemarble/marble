import { AxiosError } from "axios";
import { describe, expect, it } from "vitest";
import type { Media } from "@/types/media";
import { mergeUploadedMedia, uploadFailureReason } from "./upload-queue";

function media(id: string, type: Media["type"] = "image"): Media {
  return {
    id,
    name: `${id}.png`,
    url: `https://cdn.example.com/${id}.png`,
    type,
    size: 1024,
    alt: null,
    mimeType: "image/png",
    width: null,
    height: null,
    duration: null,
    blurHash: null,
    createdAt: "2026-12-17T00:00:00.000Z",
  };
}

describe("mergeUploadedMedia", () => {
  it("puts finished uploads in front of the queried media", () => {
    const merged = mergeUploadedMedia(
      [media("new-1"), media("new-2")],
      [media("old")]
    );
    expect(merged.map((item) => item.id)).toEqual(["new-1", "new-2", "old"]);
  });

  it("skips uploads the query already returned, so a refetch adds no duplicates", () => {
    const merged = mergeUploadedMedia(
      [media("new-1"), media("new-2")],
      [media("new-2"), media("old")]
    );
    expect(merged.map((item) => item.id)).toEqual(["new-1", "new-2", "old"]);
  });

  it("hides uploads that don't match the type filter", () => {
    const merged = mergeUploadedMedia(
      [media("clip", "video"), media("photo")],
      [],
      "image"
    );
    expect(merged.map((item) => item.id)).toEqual(["photo"]);
  });

  it("returns the queried list itself when there's nothing to add", () => {
    const queried = [media("old")];
    expect(mergeUploadedMedia([media("old")], queried)).toBe(queried);
  });
});

describe("uploadFailureReason", () => {
  it("keeps short messages as they are", () => {
    expect(uploadFailureReason(new Error("Storage limit reached."))).toBe(
      "Storage limit reached."
    );
  });

  it("keeps only the first sentence of a long message", () => {
    expect(
      uploadFailureReason(
        new Error("File type not allowed. Contact support for more help.")
      )
    ).toBe("File type not allowed.");
  });

  it("cuts a long sentence to one line", () => {
    const reason = uploadFailureReason(new Error("x".repeat(200)));
    expect(reason).toHaveLength(80);
    expect(reason.endsWith("…")).toBe(true);
  });

  it("calls a request with no response a lost connection", () => {
    expect(uploadFailureReason(new AxiosError("Network Error"))).toBe(
      "Lost connection. Try again."
    );
  });

  it("falls back when the error has no message", () => {
    expect(uploadFailureReason("nope")).toBe("Upload failed.");
  });
});
