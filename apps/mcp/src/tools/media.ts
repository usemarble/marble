import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  deleteJsonApi,
  readJsonApi,
  uploadMediaApi,
  validateApiKey,
  writeJsonApi,
} from "@/lib/api";
import { toolResult } from "@/lib/mcp";
import {
  assertPrivateApiKey,
  fetchRemoteMedia,
  filenameFromUrl,
} from "@/lib/media";
import {
  createAnnotations,
  destructiveAnnotations,
  paginationInput,
  readOnlyAnnotations,
  remoteFetchAnnotations,
} from "./shared";

const mediaType = z.enum(["image", "video", "audio", "document"]);

const mediaIdentifierInput = {
  id: z.string().min(1).describe("Media asset ID."),
};

/** Quotes a value for a POSIX shell command line. */
function shellQuote(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

interface InitiatedUpload {
  upload?: {
    url?: string;
    headers?: Record<string, string>;
  };
}

/** The ready-to-run command that sends the file to the signed URL. */
function curlCommand(result: InitiatedUpload, filePath?: string) {
  const url = result.upload?.url;
  if (!url) {
    return;
  }
  const headers = Object.entries(result.upload?.headers ?? {})
    .map(([name, value]) => `-H ${shellQuote(`${name}: ${value}`)}`)
    .join(" ");
  const file = filePath ? shellQuote(filePath) : "'PATH_TO_FILE'";
  return `curl --fail -X PUT ${headers} --data-binary @${file} ${shellQuote(url)}`;
}

const updateMediaBody = {
  name: z.string().min(1).optional().describe("Updated media display name."),
  alt: z
    .string()
    .nullable()
    .optional()
    .describe("Updated image alt text. Use null to clear it."),
};

export function registerMediaTools(
  server: McpServer,
  apiBaseUrl: string,
  apiKey: string
) {
  server.registerTool(
    "get_media",
    {
      title: "Get Media",
      description: "Get a paginated list of media assets.",
      annotations: { ...readOnlyAnnotations, title: "Get Media" },
      inputSchema: {
        ...paginationInput,
        order: z.enum(["asc", "desc"]).optional().describe("Sort order."),
        type: mediaType.optional().describe("Filter by media type."),
        query: z
          .string()
          .optional()
          .describe("Search by name, alt text, URL, or MIME type."),
      },
    },
    async (params) =>
      toolResult(await readJsonApi(apiBaseUrl, apiKey, "/v1/media", params))
  );

  server.registerTool(
    "get_media_asset",
    {
      title: "Get Media Asset",
      description: "Get a single media asset by ID.",
      annotations: { ...readOnlyAnnotations, title: "Get Media Asset" },
      inputSchema: mediaIdentifierInput,
    },
    async ({ id }) =>
      toolResult(
        await readJsonApi(
          apiBaseUrl,
          apiKey,
          `/v1/media/${encodeURIComponent(id)}`
        )
      )
  );

  server.registerTool(
    "upload_media_from_url",
    {
      title: "Upload Media From URL",
      annotations: {
        ...remoteFetchAnnotations,
        title: "Upload Media From URL",
      },
      description:
        "Fetch a remote file URL and upload it to Marble. Requires write access: a private Marble API key or a connection with content:write. The Marble API currently accepts files up to 5 MiB.",
      inputSchema: {
        url: z.url().describe("Remote file URL to fetch and upload."),
        filename: z
          .string()
          .min(1)
          .optional()
          .describe("Optional filename to use for the uploaded asset."),
      },
    },
    async ({ url, filename }) => {
      assertPrivateApiKey(apiKey);
      await validateApiKey(apiBaseUrl, apiKey);

      const blob = await fetchRemoteMedia(url);
      return toolResult(
        await uploadMediaApi(
          apiBaseUrl,
          apiKey,
          blob,
          filename ?? filenameFromUrl(url)
        )
      );
    }
  );

  server.registerTool(
    "create_media_upload",
    {
      title: "Create Media Upload",
      annotations: { ...createAnnotations, title: "Create Media Upload" },
      description:
        "Start uploading a local image, audio or video file to the Marble media library, for files on the user's machine (up to 250 MiB). Documents such as PDFs are not accepted here. Returns a signed URL that expires in 10 minutes and a curl command (pass filePath to fill in the path, or replace PATH_TO_FILE). The upload must send exactly `size` bytes. Run the command (or PUT the raw bytes with exactly the returned headers), then call complete_media_upload with the token. Needs a way to send HTTP requests from the machine that has the file, such as a shell. For a file already at a public URL, use upload_media_from_url instead. Requires write access: a private Marble API key or a connection with content:write.",
      inputSchema: {
        contentType: z
          .string()
          .min(1)
          .describe(
            "MIME type of the file, such as image/png, image/jpeg, image/webp or video/mp4."
          ),
        size: z
          .number()
          .int()
          .positive()
          .describe(
            "Exact file size in bytes, for example from `wc -c < file` or `stat`."
          ),
        name: z
          .string()
          .min(1)
          .max(255)
          .optional()
          .describe("Display name for the media asset."),
        filePath: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Path of the file on the machine that will send it. Only used to fill in the returned curl command; Marble never reads it."
          ),
      },
    },
    async ({ contentType, size, name, filePath }) => {
      const result = (await writeJsonApi(
        apiBaseUrl,
        apiKey,
        "POST",
        "/v1/media/upload/initiate",
        { contentType, size, ...(name ? { name } : {}) }
      )) as Record<string, unknown>;
      const curl = curlCommand(result as InitiatedUpload, filePath);
      return toolResult({
        ...result,
        ...(curl
          ? {
              curl,
              next: "Run the curl command from the machine that has the file. When it succeeds, call complete_media_upload with upload.token.",
            }
          : {}),
      });
    }
  );

  server.registerTool(
    "complete_media_upload",
    {
      title: "Complete Media Upload",
      annotations: { ...createAnnotations, title: "Complete Media Upload" },
      description:
        "Finish an upload started with create_media_upload, after the file was sent to the signed URL. Marble checks the file and adds it to the media library, then returns the media asset with its URL, which you can use as a post's coverImage or inside post HTML. Safe to retry. Requires write access: a private Marble API key or a connection with content:write.",
      inputSchema: {
        token: z
          .string()
          .min(1)
          .describe("upload.token returned by create_media_upload."),
        name: z
          .string()
          .min(1)
          .max(255)
          .optional()
          .describe("Display name. Overrides the name given at the start."),
        alt: z.string().optional().describe("Alt text for an image."),
      },
    },
    async ({ token, name, alt }) =>
      toolResult(
        await writeJsonApi(
          apiBaseUrl,
          apiKey,
          "POST",
          "/v1/media/upload/complete",
          {
            token,
            ...(name ? { name } : {}),
            ...(alt ? { alt } : {}),
          }
        )
      )
  );

  server.registerTool(
    "update_media",
    {
      title: "Update Media",
      description:
        "Update media asset metadata. Requires write access: a private Marble API key or a connection with content:write.",
      annotations: { ...destructiveAnnotations, title: "Update Media" },
      inputSchema: {
        ...mediaIdentifierInput,
        body: z.object(updateMediaBody),
      },
    },
    async ({ id, body }) =>
      toolResult(
        await writeJsonApi(
          apiBaseUrl,
          apiKey,
          "PATCH",
          `/v1/media/${encodeURIComponent(id)}`,
          body
        )
      )
  );

  server.registerTool(
    "delete_media",
    {
      title: "Delete Media",
      description:
        "Delete a media asset and its stored file. Requires write access: a private Marble API key or a connection with content:write.",
      annotations: { ...destructiveAnnotations, title: "Delete Media" },
      inputSchema: mediaIdentifierInput,
    },
    async ({ id }) =>
      toolResult(
        await deleteJsonApi(
          apiBaseUrl,
          apiKey,
          `/v1/media/${encodeURIComponent(id)}`
        )
      )
  );
}
