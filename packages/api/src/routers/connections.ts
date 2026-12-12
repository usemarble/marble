import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { workspaceProcedure } from "../index";
import {
  ConnectionError,
  listConnections,
  revokeConnection,
} from "../services/connections";

const workspaceInput = z.object({ workspaceId: z.string().min(1) });
const connectionOutput = z.object({
  id: z.string(),
  application: z.object({
    name: z.string(),
    uri: z.string().nullable(),
    icon: z.string().nullable(),
    origin: z.string().nullable(),
  }),
  connectedBy: z.object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
  }),
  scopes: z.array(z.string()),
  authorizedAt: z.date(),
  updatedAt: z.date(),
  isMine: z.boolean(),
});

const errorCodes = { 403: "FORBIDDEN", 404: "NOT_FOUND" } as const;
const procedure = workspaceProcedure.use(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error instanceof ConnectionError) {
      throw new ORPCError(errorCodes[error.status], {
        message: error.message,
        cause: error,
      });
    }
    throw error;
  }
});

/** Applications connected to the workspace through OAuth (MCP clients). */
export const connectionsRouter = {
  list: procedure
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/connections",
      tags: ["Connections"],
    })
    .input(workspaceInput)
    .output(z.array(connectionOutput))
    .handler(({ context }) =>
      listConnections(context, context.workspaceId, {
        userId: context.session.user.id,
        role: context.role,
      })
    ),
  revoke: procedure
    .route({
      method: "DELETE",
      path: "/workspaces/{workspaceId}/connections/{id}",
      tags: ["Connections"],
    })
    .input(workspaceInput.extend({ id: z.string().min(1) }))
    .output(z.void())
    .handler(({ context, input }) =>
      revokeConnection(
        context,
        context.workspaceId,
        { userId: context.session.user.id, role: context.role },
        input.id
      )
    ),
};
