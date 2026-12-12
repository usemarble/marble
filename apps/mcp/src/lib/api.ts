import type { QueryParams } from "@/types";
import { authHeaderValue } from "./auth";

type ApiBody = Record<string, unknown> | null;

const UNAUTHORIZED_MESSAGE =
  "Marble rejected the credentials. If this client connected to Marble by signing in, the connection may have been revoked: ask the user to reconnect. If it uses an API key, ask the user to check their Marble API key.";

/**
 * Builds a Marble API URL and serializes array query values using the comma
 * format expected by the existing API filters.
 */
function buildUrl(apiBaseUrl: string, path: string, query?: QueryParams) {
  const url = new URL(path, apiBaseUrl);

  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) {
      continue;
    }

    url.searchParams.set(
      key,
      Array.isArray(value) ? value.join(",") : String(value)
    );
  }

  return url;
}

/**
 * Calls the Marble API with the caller's credential (API key or OAuth token) and returns the parsed JSON
 * body. API failures are converted into MCP-friendly errors so agents can
 * recover or ask the user for the right fix.
 */
export async function readJsonApi(
  apiBaseUrl: string,
  apiKey: string,
  path: string,
  query?: QueryParams
) {
  return requestJsonApi(apiBaseUrl, apiKey, "GET", path, { query });
}

export async function validateApiKey(apiBaseUrl: string, apiKey: string) {
  await readJsonApi(apiBaseUrl, apiKey, "/v1/media", { limit: 1 });
}

/**
 * Sends JSON to the Marble API with the caller's API key and returns the parsed
 * JSON body. Used by create/update tools that require private Marble API keys.
 */
export async function writeJsonApi(
  apiBaseUrl: string,
  apiKey: string,
  method: "PATCH" | "POST",
  path: string,
  body: Record<string, unknown>
) {
  return requestJsonApi(apiBaseUrl, apiKey, method, path, { body });
}

/**
 * Uploads a binary body to the Marble API as multipart/form-data. The MCP tool
 * uses this for URL-based media ingestion, where the server fetches the remote
 * asset first and forwards it to Marble's media upload endpoint.
 */
export async function uploadMediaApi(
  apiBaseUrl: string,
  apiKey: string,
  file: Blob,
  filename: string
) {
  const formData = new FormData();
  formData.set("file", file, filename);

  const response = await fetch(buildUrl(apiBaseUrl, "/v1/media/upload"), {
    method: "POST",
    headers: {
      Authorization: authHeaderValue(apiKey),
      Accept: "application/json",
    },
    body: formData,
  });

  const text = await response.text();
  const body = parseApiBody(text);

  if (!response.ok) {
    const message =
      typeof body?.message === "string"
        ? body.message
        : typeof body?.error === "string"
          ? body.error
          : text || "The Marble API returned an error.";

    if (response.status === 401) {
      throw new Error(UNAUTHORIZED_MESSAGE);
    }

    throw new Error(`Marble API ${response.status}: ${message}`);
  }

  if (text && !body) {
    throw new Error("Marble API returned a non-JSON response.");
  }

  return body ?? {};
}

/**
 * Deletes a Marble API resource with the caller's API key and returns the
 * parsed JSON response.
 */
export async function deleteJsonApi(
  apiBaseUrl: string,
  apiKey: string,
  path: string
) {
  return requestJsonApi(apiBaseUrl, apiKey, "DELETE", path);
}

async function requestJsonApi(
  apiBaseUrl: string,
  apiKey: string,
  method: "DELETE" | "GET" | "PATCH" | "POST",
  path: string,
  options: {
    body?: Record<string, unknown>;
    query?: QueryParams;
  } = {}
) {
  const response = await fetch(buildUrl(apiBaseUrl, path, options.query), {
    method,
    headers: {
      Authorization: authHeaderValue(apiKey),
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();
  const body = parseApiBody(text);

  if (!response.ok) {
    const message =
      typeof body?.message === "string"
        ? body.message
        : typeof body?.error === "string"
          ? body.error
          : text || "The Marble API returned an error.";

    if (response.status === 401) {
      throw new Error(UNAUTHORIZED_MESSAGE);
    }

    throw new Error(`Marble API ${response.status}: ${message}`);
  }

  if (text && !body) {
    throw new Error("Marble API returned a non-JSON response.");
  }

  return body ?? {};
}

function parseApiBody(text: string): ApiBody {
  if (!text) {
    return null;
  }

  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : { value };
  } catch {
    return null;
  }
}
