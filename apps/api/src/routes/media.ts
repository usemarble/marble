import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import {
  cacheKey,
  createCacheClient,
  hashQueryParams,
} from "@marble/api/lib/cache";
import { transact } from "@marble/api/lib/transaction";
import {
  completeUpload,
  initiateUpload,
  UploadError,
  verifyUploadIntent,
} from "@marble/api/services/uploads";
import { createRecordId } from "@marble/db/id";
import { media as mediaTable } from "@marble/db/schema";
import { toMediaPayload, withChanges } from "@marble/events";
import { and, asc, count, desc, eq, ilike, or } from "drizzle-orm";
import { eventActor } from "@/lib/actor";
import { ALLOWED_MEDIA_MIME_TYPES, MAX_UPLOAD_SIZE } from "@/lib/constants";
import { serviceContext } from "@/lib/context";
import {
  extensionFromFile,
  getImageDimensions,
  getMediaType,
  isSafeMediaStorageKey,
  publicUrl,
  serializeMedia,
  trackMediaUploadUsage,
} from "@/lib/media";
import { requireWorkspaceId } from "@/lib/workspace";
import {
  DeleteResponseSchema,
  ErrorSchema,
  ForbiddenSchema,
  NotFoundSchema,
  PageNotFoundSchema,
  ServerErrorSchema,
} from "@/schemas/common";
import {
  CompleteMediaUploadBodySchema,
  InitiateMediaUploadBodySchema,
  InitiateMediaUploadResponseSchema,
  MediaListResponseSchema,
  MediaParamsSchema,
  MediaQuerySchema,
  MediaResponseSchema,
  UpdateMediaBodySchema,
  UploadMediaBodySchema,
} from "@/schemas/media";
import type { ApiKeyApp } from "@/types/env";

const media = new OpenAPIHono<ApiKeyApp>();

function isUploadedFile(value: unknown): value is File {
  return value !== null && typeof value !== "string";
}

function buildMediaListWhere(
  workspaceId: string,
  query: {
    type?: "image" | "video" | "audio" | "document";
    query?: string;
  }
) {
  const conditions = [eq(mediaTable.workspaceId, workspaceId)];

  if (query.type) {
    conditions.push(eq(mediaTable.type, query.type));
  }

  if (query.query) {
    const searchPattern = `%${query.query}%`;
    const searchCondition = or(
      ilike(mediaTable.name, searchPattern),
      ilike(mediaTable.alt, searchPattern),
      ilike(mediaTable.url, searchPattern),
      ilike(mediaTable.mimeType, searchPattern)
    );

    if (searchCondition) {
      conditions.push(searchCondition);
    }
  }

  return and(...conditions);
}

const listMediaRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Media"],
  summary: "List media assets",
  description: "Retrieve media assets for the authenticated workspace.",
  request: { query: MediaQuerySchema },
  responses: {
    200: {
      content: { "application/json": { schema: MediaListResponseSchema } },
      description: "Media assets retrieved successfully",
    },
    400: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Invalid query parameters",
    },
    404: {
      content: { "application/json": { schema: PageNotFoundSchema } },
      description: "Page number does not exist",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

const getMediaRoute = createRoute({
  method: "get",
  path: "/{id}",
  tags: ["Media"],
  summary: "Get media asset",
  description: "Retrieve a single media asset by ID.",
  request: { params: MediaParamsSchema },
  responses: {
    200: {
      content: { "application/json": { schema: MediaResponseSchema } },
      description: "Media asset retrieved successfully",
    },
    404: {
      content: { "application/json": { schema: NotFoundSchema } },
      description: "Media asset not found",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

const updateMediaRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Media"],
  summary: "Update media asset",
  description: "Update media asset metadata. Requires a private API key.",
  request: {
    params: MediaParamsSchema,
    body: {
      content: { "application/json": { schema: UpdateMediaBodySchema } },
      required: true,
    },
  },
  responses: {
    200: {
      content: { "application/json": { schema: MediaResponseSchema } },
      description: "Media asset updated successfully",
    },
    400: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Invalid request body",
    },
    403: {
      content: { "application/json": { schema: ForbiddenSchema } },
      description: "Public API key used for write operation",
    },
    404: {
      content: { "application/json": { schema: NotFoundSchema } },
      description: "Media asset not found",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

const deleteMediaRoute = createRoute({
  method: "delete",
  path: "/{id}",
  tags: ["Media"],
  summary: "Delete media asset",
  description:
    "Delete a media asset and its R2 object. Requires a private API key.",
  request: { params: MediaParamsSchema },
  responses: {
    200: {
      content: { "application/json": { schema: DeleteResponseSchema } },
      description: "Media asset deleted successfully",
    },
    403: {
      content: { "application/json": { schema: ForbiddenSchema } },
      description: "Public API key used for write operation",
    },
    404: {
      content: { "application/json": { schema: NotFoundSchema } },
      description: "Media asset not found",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

const uploadMediaRoute = createRoute({
  method: "post",
  path: "/upload",
  tags: ["Media"],
  summary: "Upload media asset",
  description:
    "Upload a media file and create a media asset. Requires a private API key. Maximum file size is 5 MiB.",
  request: {
    body: {
      content: { "multipart/form-data": { schema: UploadMediaBodySchema } },
      required: true,
    },
  },
  responses: {
    201: {
      content: { "application/json": { schema: MediaResponseSchema } },
      description: "Media asset uploaded successfully",
    },
    400: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Invalid upload request",
    },
    403: {
      content: { "application/json": { schema: ForbiddenSchema } },
      description: "Public API key used for write operation",
    },
    413: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "File exceeds the upload size limit",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

const initiateMediaUploadRoute = createRoute({
  method: "post",
  path: "/upload/initiate",
  tags: ["Media"],
  summary: "Start a direct media upload",
  description:
    "Get a signed URL to PUT a file straight to storage, for images, audio and video up to 250 MiB. The PUT must send exactly `size` bytes with the returned headers; storage refuses any other length, and the URL can only create the file, not replace it. Then call the complete endpoint with the token. The URL expires after 10 minutes. Documents such as PDFs use the multipart upload endpoint. Requires a private API key.",
  request: {
    body: {
      content: {
        "application/json": { schema: InitiateMediaUploadBodySchema },
      },
      required: true,
    },
  },
  responses: {
    201: {
      content: {
        "application/json": { schema: InitiateMediaUploadResponseSchema },
      },
      description: "Signed upload URL created",
    },
    400: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Unsupported file type or size",
    },
    403: {
      content: { "application/json": { schema: ForbiddenSchema } },
      description: "Public API key used, or media storage limit reached",
    },
    429: {
      content: { "application/json": { schema: ErrorSchema } },
      description: "Too many uploads",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

const completeMediaUploadRoute = createRoute({
  method: "post",
  path: "/upload/complete",
  tags: ["Media"],
  summary: "Complete a direct media upload",
  description:
    "Check the file sent to the signed URL and create the media asset. Safe to retry. Requires a private API key.",
  request: {
    body: {
      content: {
        "application/json": { schema: CompleteMediaUploadBodySchema },
      },
      required: true,
    },
  },
  responses: {
    201: {
      content: { "application/json": { schema: MediaResponseSchema } },
      description: "Media asset created",
    },
    400: {
      content: { "application/json": { schema: ErrorSchema } },
      description:
        "Invalid or expired token, or the uploaded file does not match it",
    },
    403: {
      content: { "application/json": { schema: ForbiddenSchema } },
      description: "Public API key used, or media storage limit reached",
    },
    404: {
      content: { "application/json": { schema: NotFoundSchema } },
      description: "No file was uploaded to the signed URL",
    },
    500: {
      content: { "application/json": { schema: ServerErrorSchema } },
      description: "Server error",
    },
  },
});

/** Who the upload belongs to: the API key, or the user behind an MCP connection. */
function uploadActor(c: Parameters<typeof eventActor>[0], workspaceId: string) {
  const { actorType, actorId } = eventActor(c);
  return { id: actorId ?? `workspace:${workspaceId}`, type: actorType };
}

const uploadErrorTitles = {
  400: "Invalid upload request",
  403: "Forbidden",
  404: "Not found",
  429: "Too many requests",
  500: "Failed to upload media",
} as const;

/** Reads an image's dimensions from the start of the stored object. */
async function storedImageDimensions(
  storage: R2Bucket,
  key: string,
  mimeType: string
) {
  if (!mimeType.startsWith("image/")) {
    return {};
  }
  const object = await storage.get(key, {
    range: { offset: 0, length: 512 * 1024 },
  });
  if (!object) {
    return {};
  }
  return getImageDimensions(await object.arrayBuffer());
}

media.openapi(listMediaRoute, async (c) => {
  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const cache = createCacheClient(c.env.REDIS_URL, c.env.REDIS_TOKEN);
    const query = c.req.valid("query");
    const { limit, page, order, type } = query;
    const skip = (page - 1) * limit;
    const where = buildMediaListWhere(workspaceId, {
      type,
      query: query.query,
    });

    const key = cacheKey(workspaceId, "media", "list", hashQueryParams(query));

    const response = await cache.getOrSet(key, async () => {
      const [items, totalItemsResult] = await Promise.all([
        db.query.media.findMany({
          where,
          orderBy:
            order === "asc"
              ? asc(mediaTable.createdAt)
              : desc(mediaTable.createdAt),
          limit,
          offset: skip,
        }),
        db.select({ value: count() }).from(mediaTable).where(where),
      ]);

      const totalItems = totalItemsResult[0]?.value ?? 0;
      const totalPages = Math.ceil(totalItems / limit);

      return {
        media: items.map(serializeMedia),
        pagination: {
          limit,
          currentPage: page,
          nextPage: page < totalPages ? page + 1 : null,
          previousPage: page > 1 ? page - 1 : null,
          totalPages,
          totalItems,
        },
      };
    });

    if (
      page > response.pagination.totalPages &&
      response.pagination.totalItems > 0
    ) {
      return c.json(
        {
          error: "Invalid page number" as const,
          details: {
            message: `Page ${page} does not exist.`,
            totalPages: response.pagination.totalPages,
            requestedPage: page,
          },
        },
        404 as const
      );
    }

    return c.json(response, 200 as const);
  } catch (error) {
    console.error("Error fetching media:", error);
    return c.json(
      {
        error: "Failed to fetch media",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

media.openapi(getMediaRoute, async (c) => {
  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const { id } = c.req.valid("param");

    const item = await db.query.media.findFirst({
      where: and(
        eq(mediaTable.id, id),
        eq(mediaTable.workspaceId, workspaceId)
      ),
    });

    if (!item) {
      return c.json(
        {
          error: "Media not found",
          message: "The requested media asset does not exist",
        },
        404 as const
      );
    }

    return c.json({ media: serializeMedia(item) }, 200 as const);
  } catch (error) {
    console.error("Error fetching media asset:", error);
    return c.json(
      {
        error: "Failed to fetch media",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

media.openapi(updateMediaRoute, async (c) => {
  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");

    const existing = await db.query.media.findFirst({
      where: and(
        eq(mediaTable.id, id),
        eq(mediaTable.workspaceId, workspaceId)
      ),
    });

    if (!existing) {
      return c.json(
        {
          error: "Media not found",
          message: "The requested media asset does not exist",
        },
        404 as const
      );
    }

    const updated = await transact(
      serviceContext(c),
      async ({ tx, emitEvent, invalidate }) => {
        const [row] = await tx
          .update(mediaTable)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.alt !== undefined ? { alt: body.alt } : {}),
            updatedAt: new Date(),
          })
          .where(eq(mediaTable.id, id))
          .returning();

        if (!row) {
          return null;
        }

        invalidate(workspaceId, "media");
        await emitEvent({
          type: "media_updated",
          workspaceId,
          resourceType: "media",
          resourceId: row.id,
          ...eventActor(c),
          payload: withChanges(toMediaPayload(row), Object.keys(body)),
        });
        return row;
      }
    );

    if (!updated) {
      return c.json(
        {
          error: "Failed to update media",
          message: "An unexpected error occurred",
        },
        500 as const
      );
    }

    return c.json({ media: serializeMedia(updated) }, 200 as const);
  } catch (error) {
    console.error("Error updating media asset:", error);
    return c.json(
      {
        error: "Failed to update media",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

media.openapi(deleteMediaRoute, async (c) => {
  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const { id } = c.req.valid("param");

    const existing = await db.query.media.findFirst({
      where: and(
        eq(mediaTable.id, id),
        eq(mediaTable.workspaceId, workspaceId)
      ),
    });

    if (!existing) {
      return c.json(
        {
          error: "Media not found",
          message: "The requested media asset does not exist",
        },
        404 as const
      );
    }

    if (!isSafeMediaStorageKey(existing.storageKey)) {
      return c.json(
        {
          error: "Invalid media storage key",
          message: "The media asset does not reference a valid storage object",
        },
        500 as const
      );
    }

    await transact(serviceContext(c), async ({ tx, emitEvent, invalidate }) => {
      await tx.delete(mediaTable).where(eq(mediaTable.id, id));
      invalidate(workspaceId, "media");
      await emitEvent({
        type: "media_deleted",
        workspaceId,
        resourceType: "media",
        resourceId: id,
        ...eventActor(c),
        payload: toMediaPayload(existing),
      });
    });

    c.executionCtx.waitUntil(c.env.STORAGE.delete(existing.storageKey));

    return c.json({ id }, 200 as const);
  } catch (error) {
    console.error("Error deleting media asset:", error);
    return c.json(
      {
        error: "Failed to delete media",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

media.openapi(uploadMediaRoute, async (c) => {
  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const formData = await c.req.formData();
    const file = formData.get("file");

    if (!isUploadedFile(file)) {
      return c.json(
        {
          error: "Invalid upload request",
          message: "A file field is required",
        },
        400 as const
      );
    }
    if (file.size > MAX_UPLOAD_SIZE) {
      return c.json(
        {
          error: "File too large",
          message: `Media uploads are limited to ${MAX_UPLOAD_SIZE / 1024 / 1024} MiB`,
        },
        413 as const
      );
    }

    const contentType = file.type || "application/octet-stream";
    if (
      !(ALLOWED_MEDIA_MIME_TYPES as readonly string[]).includes(contentType)
    ) {
      return c.json(
        {
          error: "Unsupported file type",
          message: `File type ${contentType} is not allowed`,
        },
        400 as const
      );
    }

    const fileBuffer = await file.arrayBuffer();
    const dimensions = contentType.startsWith("image/")
      ? getImageDimensions(fileBuffer)
      : {};
    const extension = extensionFromFile(file);
    const id = createRecordId();
    const key = `media/${workspaceId}/${id}.${extension}`;
    const nameField = formData.get("name");
    const altField = formData.get("alt");
    const name =
      typeof nameField === "string" && nameField.trim()
        ? nameField.trim()
        : file.name || `media-${id}`;
    const alt =
      typeof altField === "string" && altField.trim() ? altField.trim() : null;

    await c.env.STORAGE.put(key, fileBuffer, {
      httpMetadata: { contentType },
      customMetadata: {
        workspaceId,
        originalFilename: file.name,
      },
    });

    let created: NonNullable<
      Awaited<ReturnType<typeof db.query.media.findFirst>>
    >;

    try {
      created = await transact(
        serviceContext(c),
        async ({ tx, emitEvent, invalidate }) => {
          const [inserted] = await tx
            .insert(mediaTable)
            .values({
              id,
              name,
              alt,
              url: publicUrl(c.env.STORAGE_PUBLIC_URL, key),
              storageKey: key,
              size: file.size,
              mimeType: contentType,
              width: dimensions.width,
              height: dimensions.height,
              type: getMediaType(contentType),
              workspaceId,
              updatedAt: new Date(),
            })
            .returning();

          if (!inserted) {
            throw new Error("Failed to create media record");
          }

          invalidate(workspaceId, "media");
          await emitEvent({
            type: "media_uploaded",
            workspaceId,
            resourceType: "media",
            resourceId: inserted.id,
            ...eventActor(c),
            payload: toMediaPayload(inserted),
          });
          return inserted;
        }
      );
    } catch (error) {
      await c.env.STORAGE.delete(key);
      throw error;
    }

    c.executionCtx.waitUntil(
      trackMediaUploadUsage(db, workspaceId, file.size).catch((error) => {
        console.error("[media.upload] Failed to track media usage:", error);
      })
    );

    return c.json({ media: serializeMedia(created) }, 201 as const);
  } catch (error) {
    console.error("Error uploading media asset:", error);
    return c.json(
      {
        error: "Failed to upload media",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

media.openapi(initiateMediaUploadRoute, async (c) => {
  try {
    const workspaceId = requireWorkspaceId(c);
    const body = c.req.valid("json");
    const upload = await initiateUpload(
      serviceContext(c),
      uploadActor(c, workspaceId),
      workspaceId,
      "member",
      {
        type: "media",
        fileType: body.contentType,
        fileSize: body.size,
        name: body.name,
        bindSize: true,
      }
    );
    return c.json(
      {
        upload: {
          url: upload.url,
          method: "PUT" as const,
          headers: upload.headers,
          token: upload.token,
          expiresAt: new Date(upload.expiresAt).toISOString(),
        },
      },
      201 as const
    );
  } catch (error) {
    if (error instanceof UploadError && error.status !== 404) {
      return c.json(
        { error: uploadErrorTitles[error.status], message: error.message },
        error.status
      );
    }
    console.error("Error starting media upload:", error);
    return c.json(
      {
        error: "Failed to start upload",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

media.openapi(completeMediaUploadRoute, async (c) => {
  try {
    const db = c.get("db");
    const workspaceId = requireWorkspaceId(c);
    const body = c.req.valid("json");
    const intent = await verifyUploadIntent(
      c.env.BETTER_AUTH_SECRET,
      body.token
    );
    const actor = uploadActor(c, workspaceId);
    // Check ownership before reading anything from storage.
    if (
      intent.type !== "media" ||
      intent.workspaceId !== workspaceId ||
      intent.userId !== actor.id
    ) {
      throw new UploadError(400, "Invalid upload intent");
    }
    const dimensions = await storedImageDimensions(
      c.env.STORAGE,
      intent.key,
      intent.mimeType
    ).catch(() => ({}));
    const completed = await completeUpload(
      serviceContext(c),
      actor,
      workspaceId,
      "member",
      {
        token: body.token,
        type: "media",
        key: intent.key,
        fileType: intent.mimeType,
        fileSize: intent.size,
        name: body.name,
        alt: body.alt?.trim() || null,
        ...dimensions,
      }
    );
    if (!("id" in completed)) {
      throw new UploadError(500, "Failed to complete upload");
    }
    const record = await db.query.media.findFirst({
      where: and(
        eq(mediaTable.id, completed.id),
        eq(mediaTable.workspaceId, workspaceId)
      ),
    });
    if (!record) {
      throw new UploadError(500, "Failed to complete upload");
    }
    return c.json({ media: serializeMedia(record) }, 201 as const);
  } catch (error) {
    if (error instanceof UploadError && error.status !== 429) {
      return c.json(
        { error: uploadErrorTitles[error.status], message: error.message },
        error.status
      );
    }
    console.error("Error completing media upload:", error);
    return c.json(
      {
        error: "Failed to complete upload",
        message: "An unexpected error occurred",
      },
      500 as const
    );
  }
});

export default media;
