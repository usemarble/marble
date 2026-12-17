// @vitest-environment happy-dom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MotionGlobalConfig } from "motion/react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Media } from "@/types/media";
import PageClient from "./page-client";

const state = vi.hoisted(() => ({
  list: vi.fn(),
  uploadFile: vi.fn(),
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@/hooks/use-workspace-id", () => ({ useWorkspaceId: () => "ws" }));
vi.mock("@/lib/search-params", () => ({
  useMediaPageFilters: () => [
    {
      page: 1,
      perPage: 20,
      search: "",
      sort: "createdAt_desc",
      type: "all",
    },
    vi.fn(),
  ],
}));
vi.mock("@/lib/orpc", () => ({
  orpc: {
    media: {
      list: {
        key: () => ["media"],
        queryOptions: ({ input }: { input: unknown }) => ({
          queryKey: ["media", input],
          queryFn: state.list,
        }),
      },
      editor: { key: () => ["media-editor"] },
    },
  },
}));
vi.mock("@/lib/media/upload", () => ({ uploadFile: state.uploadFile }));
vi.mock("@marble/ui/components/sonner", () => ({ toast: state.toast }));
vi.mock("@/components/media/delete-modal", () => ({
  DeleteMediaModal: () => null,
}));
vi.mock("next/image", () => ({
  default: ({ alt, src }: { alt: string; src: string }) => (
    // biome-ignore lint/performance/noImgElement: test stand-in for next/image
    <img alt={alt} height={10} src={src} width={10} />
  ),
}));
vi.mock("@/components/layout/header-sidebar-trigger", () => ({
  HeaderSidebarTrigger: () => null,
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspace: "acme" }),
  usePathname: () => "/acme/media",
  useRouter: () => ({ push: vi.fn() }),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function media(id: string): Media {
  return {
    id,
    name: `${id}.png`,
    url: `https://cdn.example.com/${id}.png`,
    type: "image",
    size: 2048,
    alt: null,
    mimeType: "image/png",
    width: 10,
    height: 10,
    duration: null,
    blurHash: null,
    createdAt: "2026-12-17T00:00:00.000Z",
  };
}

function listResponse(items: Media[]) {
  return {
    media: items,
    hasAnyMedia: items.length > 0,
    pageCount: 1,
    totalCount: items.length,
  };
}

function image(name: string) {
  return new File(["x"], name, { type: "image/png" });
}

/** A drag event carrying files, as the browser sends it. */
function fileDrag(type: string, files: File[] = []) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { types: ["Files"], files, dropEffect: "none" },
  });
  return event;
}

// happy-dom cancels the fade-in animations on unmount; they aren't under test.
MotionGlobalConfig.skipAnimations = true;

let root: Root;
let host: HTMLDivElement;
let sidebar: HTMLElement;
let library: Media[];
let queryClient: QueryClient;

const query = (selector: string) => host.querySelector(selector);
const overlay = () => query("[data-testid='media-drop-overlay']");
const contentArea = () => query("section") as HTMLElement;
const header = () => query("header") as HTMLElement;
const pendingRows = () =>
  Array.from(
    host.querySelectorAll<HTMLElement>("[data-testid='pending-upload-row']")
  ).map(
    (row) =>
      `${row.textContent?.split(/(Queued|Uploading|Failed)/)[0]}:${row.dataset.status}`
  );
const rowNames = () =>
  Array.from(host.querySelectorAll("tbody tr")).map((row) => {
    const pending = (row as HTMLElement).dataset.status;
    const name = row.querySelector("td:nth-child(2) p")?.textContent;
    return pending ? `${name} (${pending})` : name;
  });

/**
 * Node 25 and later define their own `localStorage`, which is undefined
 * without a storage file and hides happy-dom's, so the page's toolbar can't
 * read its saved view. Give each test its own in-memory storage.
 */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => Array.from(items.keys())[index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, String(value));
    },
  };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mount() {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <PageClient />
      </QueryClientProvider>
    );
  });
  await flush();
}

async function dispatch(target: EventTarget, event: Event) {
  await act(async () => {
    target.dispatchEvent(event);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", memoryStorage());
  library = [];
  state.list.mockImplementation(() => Promise.resolve(listResponse(library)));
  sidebar = document.createElement("aside");
  host = document.createElement("div");
  document.body.append(sidebar, host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  sidebar.remove();
  host.remove();
  vi.unstubAllGlobals();
});

describe("media page drag and drop", () => {
  it("opens the drop target only over the content area", async () => {
    library = [media("old")];
    await mount();

    await dispatch(sidebar, fileDrag("dragenter"));
    expect(overlay()).toBeNull();

    await dispatch(header(), fileDrag("dragenter"));
    expect(overlay()).toBeNull();

    await dispatch(contentArea(), fileDrag("dragenter"));
    expect(overlay()).not.toBeNull();
    expect(overlay()?.parentElement).toBe(contentArea());

    // Leaving the content area clears it.
    await dispatch(overlay() as Element, fileDrag("dragleave"));
    expect(overlay()).toBeNull();
  });

  it("ignores drags that carry no files", async () => {
    library = [media("old")];
    await mount();

    const textDrag = new Event("dragenter", { bubbles: true });
    Object.defineProperty(textDrag, "dataTransfer", {
      value: { types: ["text/plain"], files: [] },
    });
    await dispatch(contentArea(), textDrag);
    expect(overlay()).toBeNull();
  });

  it("works in the empty library and clears on drop", async () => {
    const upload = deferred<Media>();
    state.uploadFile.mockReturnValueOnce(upload.promise);
    await mount();
    expect(host.textContent).toContain("Upload Media");

    await dispatch(contentArea(), fileDrag("dragenter"));
    expect(overlay()).not.toBeNull();

    await dispatch(
      overlay() as Element,
      fileDrag("drop", [
        image("first.png"),
        new File(["x"], "notes.pdf", { type: "application/pdf" }),
      ])
    );

    expect(overlay()).toBeNull();
    expect(state.toast.error).toHaveBeenCalledWith(
      'File "notes.pdf" is not a supported file type.'
    );
    // The empty state gives way to the table with the dropped file in it.
    expect(rowNames()).toEqual(["first.png (uploading)"]);

    library = [media("first")];
    await act(async () => {
      upload.resolve(media("first"));
    });
    await flush();
    expect(rowNames()).toEqual(["first.png"]);
  });
});

describe("media page live upload rows", () => {
  it("counts finished uploads in the footer before the library refetches", async () => {
    const first = deferred<Media>();
    const second = deferred<Media>();
    state.uploadFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await mount();

    await dispatch(contentArea(), fileDrag("dragenter"));
    await dispatch(
      overlay() as Element,
      fileDrag("drop", [image("a.png"), image("b.png")])
    );
    expect(host.textContent).toContain("Showing 0 of 0 media items.");

    await act(async () => {
      first.resolve(media("a"));
    });
    expect(host.textContent).toContain("Showing 1 of 1 media item.");

    library = [media("b"), media("a")];
    await act(async () => {
      second.resolve(media("b"));
    });
    await flush();
    expect(host.textContent).toContain("Showing 2 of 2 media items.");
  });

  it("shows only the badge while a file waits or uploads, and lines dismiss up with the menus", async () => {
    library = [media("old")];
    const first = deferred<Media>();
    state.uploadFile.mockReturnValueOnce(first.promise);
    await mount();

    await dispatch(contentArea(), fileDrag("dragenter"));
    await dispatch(
      overlay() as Element,
      fileDrag("drop", [image("a.png"), image("b.png")])
    );
    const [uploading, queued] = Array.from(
      host.querySelectorAll<HTMLElement>("[data-testid='pending-upload-row']")
    );
    expect(uploading?.querySelector("td:nth-child(2)")?.textContent).toBe(
      "a.pngUploading"
    );
    expect(queued?.querySelector("td:nth-child(2)")?.textContent).toBe(
      "b.pngQueued"
    );

    state.uploadFile.mockRejectedValueOnce(new Error("Too large."));
    await act(async () => {
      first.reject(new Error("Input validation failed"));
    });
    const failed = host.querySelector<HTMLElement>(
      "[data-testid='pending-upload-row'][data-status='failed']"
    );
    const actionsCell = failed?.querySelector("td:last-child");
    expect(actionsCell?.firstElementChild?.className).toContain("justify-end");
    expect(
      actionsCell?.querySelector("[aria-label='Dismiss a.png']")
    ).not.toBeNull();
  });

  it("shows queued rows at once and swaps each for its saved item in place", async () => {
    library = [media("old")];
    const first = deferred<Media>();
    const second = deferred<Media>();
    const third = deferred<Media>();
    state.uploadFile
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    await mount();

    await dispatch(contentArea(), fileDrag("dragenter"));
    await dispatch(
      overlay() as Element,
      fileDrag("drop", [image("a.png"), image("b.png"), image("c.png")])
    );

    expect(rowNames()).toEqual([
      "a.png (uploading)",
      "b.png (queued)",
      "c.png (queued)",
      "old.png",
    ]);
    expect(pendingRows()).toHaveLength(3);
    expect(host.textContent).toContain("Queued");

    await act(async () => {
      first.resolve(media("a"));
    });
    expect(rowNames()).toEqual([
      "a.png",
      "b.png (uploading)",
      "c.png (queued)",
      "old.png",
    ]);

    // A refetch mid-batch that already has a.png doesn't list it twice.
    library = [media("a"), media("old")];
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    expect(rowNames()).toEqual([
      "a.png",
      "b.png (uploading)",
      "c.png (queued)",
      "old.png",
    ]);

    await act(async () => {
      second.reject(new Error("Storage limit reached. Upgrade your plan."));
    });
    expect(rowNames()).toEqual([
      "a.png",
      "b.png (failed)",
      "c.png (uploading)",
      "old.png",
    ]);
    expect(host.textContent).toContain("Storage limit reached.");
    expect(host.textContent).not.toContain("Upgrade your plan");

    // The refetch after the batch already has a.png and c.png: no duplicates.
    library = [media("c"), media("a"), media("old")];
    await act(async () => {
      third.resolve(media("c"));
    });
    await flush();

    expect(state.toast.warning).toHaveBeenCalledWith(
      "Uploaded 2 files, 1 failed."
    );
    expect(rowNames()).toEqual(["b.png (failed)", "c.png", "a.png", "old.png"]);
    expect(new Set(rowNames()).size).toBe(rowNames().length);

    // Dismissing the failed row leaves just the library.
    const dismiss = host.querySelector(
      "[aria-label='Dismiss b.png']"
    ) as HTMLButtonElement;
    await act(async () => {
      dismiss.click();
    });
    expect(rowNames()).toEqual(["c.png", "a.png", "old.png"]);
  });

  it("keeps the upload button working while a batch runs", async () => {
    library = [media("old")];
    const first = deferred<Media>();
    state.uploadFile.mockReturnValueOnce(first.promise);
    await mount();

    await dispatch(contentArea(), fileDrag("dragenter"));
    await dispatch(overlay() as Element, fileDrag("drop", [image("a.png")]));

    const button = Array.from(host.querySelectorAll("button")).find((el) =>
      el.textContent?.includes("Upload")
    );
    expect(button?.disabled).toBe(false);
  });
});
