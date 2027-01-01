import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";

/**
 * The workspace that keyAuthorization read from the request's API key or OAuth
 * token. Use this in route handlers before any database query.
 * @throws HTTPException 400 if workspaceId is missing
 */
export const requireWorkspaceId = (c: Context): string => {
  const workspaceId = c.get("workspaceId") as string | undefined;
  if (!workspaceId) {
    throw new HTTPException(400, {
      message: "Workspace ID is required",
    });
  }
  return workspaceId;
};
