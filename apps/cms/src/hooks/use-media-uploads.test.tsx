// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Media } from "@/types/media";
import { useMediaUploads } from "./use-media-uploads";

const state = vi.hoisted(() => ({
  uploadFile: vi.fn(),
}));

vi.mock("@/lib/media/upload", () => ({ uploadFile: state.uploadFile }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function savedMedia(id: string): Media {
  return {
    id,
    name: `${id}.png`,
    url: `https://cdn.example.com/${id}.png`,
    type: "image",
    size: 10,
    alt: null,
    mimeType: "image/png",
    width: null,
    height: null,
    duration: null,
    blurHash: null,
    createdAt: "2026-12-17T00:00:00.000Z",
  };
}

function file(name: string) {
  return new File(["x"], name, { type: "image/png" });
}

let root: Root;
let uploads: ReturnType<typeof useMediaUploads>;
const onBatchSettled = vi.fn();

function Probe() {
  uploads = useMediaUploads({ workspaceId: "ws", onBatchSettled });
  return null;
}

const statuses = () =>
  uploads.pending.map((item) => `${item.name}:${item.status}`);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(<Probe />);
  });
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe("useMediaUploads", () => {
  it("shows every file at once and uploads them one at a time", async () => {
    const first = deferred<Media>();
    const second = deferred<Media>();
    const third = deferred<Media>();
    state.uploadFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);

    await act(async () => {
      uploads.add([file("a.png"), file("b.png"), file("c.png")]);
    });

    expect(statuses()).toEqual([
      "a.png:uploading",
      "b.png:queued",
      "c.png:queued",
    ]);
    expect(uploads.isUploading).toBe(true);
    expect(state.uploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve(savedMedia("media-a"));
    });

    // a.png is now its saved record, and b.png has started.
    expect(uploads.uploaded.map((item) => item.id)).toEqual(["media-a"]);
    expect(statuses()).toEqual(["b.png:uploading", "c.png:queued"]);
    expect(state.uploadFile).toHaveBeenCalledTimes(2);

    await act(async () => {
      second.reject(new Error("Storage limit reached. Upgrade your plan."));
    });

    // The failure stays on its row with a short reason, and the batch goes on.
    expect(statuses()).toEqual(["b.png:failed", "c.png:uploading"]);
    expect(uploads.pending[0]?.error).toBe("Storage limit reached.");
    expect(state.uploadFile).toHaveBeenCalledTimes(3);
    expect(onBatchSettled).not.toHaveBeenCalled();

    await act(async () => {
      third.resolve(savedMedia("media-c"));
    });

    expect(onBatchSettled).toHaveBeenCalledWith({ uploaded: 2, failed: 1 });
    expect(statuses()).toEqual(["b.png:failed"]);
    expect(uploads.isUploading).toBe(false);
    // After the library refetch, the local copies are dropped.
    expect(uploads.uploaded).toEqual([]);

    await act(async () => {
      uploads.dismiss(uploads.pending[0]?.id ?? "");
    });
    expect(uploads.pending).toEqual([]);
  });

  it("keeps finished uploads until the refetch resolves", async () => {
    const refetch = deferred<void>();
    onBatchSettled.mockReturnValueOnce(refetch.promise);
    state.uploadFile.mockResolvedValueOnce(savedMedia("media-a"));

    await act(async () => {
      uploads.add([file("a.png")]);
    });

    expect(onBatchSettled).toHaveBeenCalledWith({ uploaded: 1, failed: 0 });
    expect(uploads.uploaded.map((item) => item.id)).toEqual(["media-a"]);

    await act(async () => {
      refetch.resolve();
    });
    expect(uploads.uploaded).toEqual([]);
  });

  it("queues files added while a batch runs behind it", async () => {
    const first = deferred<Media>();
    state.uploadFile
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(savedMedia("media-b"));

    await act(async () => {
      uploads.add([file("a.png")]);
    });
    await act(async () => {
      uploads.add([file("b.png")]);
    });

    expect(statuses()).toEqual(["a.png:uploading", "b.png:queued"]);
    expect(state.uploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve(savedMedia("media-a"));
    });

    expect(state.uploadFile).toHaveBeenCalledTimes(2);
    expect(onBatchSettled).toHaveBeenCalledTimes(1);
    expect(onBatchSettled).toHaveBeenCalledWith({ uploaded: 2, failed: 0 });
  });

  it("forgets a finished upload that was deleted before the refetch", async () => {
    const refetch = deferred<void>();
    onBatchSettled.mockReturnValueOnce(refetch.promise);
    state.uploadFile.mockResolvedValueOnce(savedMedia("media-a"));

    await act(async () => {
      uploads.add([file("a.png")]);
    });
    await act(async () => {
      uploads.forget(["media-a"]);
    });
    expect(uploads.uploaded).toEqual([]);

    await act(async () => {
      refetch.resolve();
    });
  });
});
