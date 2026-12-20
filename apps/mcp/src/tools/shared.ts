import { z } from "zod";

// Every tool states all three hints. Marble tools only touch the caller's own
// workspace, so they are closed-world, except fetching a remote URL for media
// and writing posts, which can publish to the workspace's live site.

export const readOnlyAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** Creates new content without changing or removing anything existing. */
export const createAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
} as const;

/** Updates overwrite existing content and deletes remove it. */
export const destructiveAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
} as const;

/** create_post can publish straight to the workspace's live site. */
export const publishAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
} as const;

/** update_post overwrites a post and can change what the live site shows. */
export const destructivePublishAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
} as const;

/** upload_media_from_url fetches an arbitrary public URL. */
export const remoteFetchAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
} as const;

export const paginationInput = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Number of items per page. Defaults to the Marble API default."),
  page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Page number. Defaults to page 1."),
};

export const identifierInput = {
  identifier: z.string().min(1).describe("Resource ID or slug."),
};

export const namedResourceBody = {
  name: z.string().min(1).describe("Display name."),
  slug: z.string().min(1).describe("URL-friendly slug."),
  description: z.string().optional().describe("Optional description."),
};

export const updateNamedResourceBody = {
  name: z.string().min(1).optional().describe("Updated display name."),
  slug: z.string().min(1).optional().describe("Updated URL-friendly slug."),
  description: z
    .string()
    .nullable()
    .optional()
    .describe("Updated description. Use null to clear it."),
};
