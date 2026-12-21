CREATE TABLE "workspace_limit_override" (
	"workspaceId" text PRIMARY KEY NOT NULL,
	"maxApiRequests" integer,
	"maxWebhookEvents" integer,
	"maxMediaStorage" integer,
	"maxMembers" integer,
	"maxAuthors" integer,
	"reason" text NOT NULL,
	"expiresAt" timestamp (3),
	"createdAt" timestamp (3) NOT NULL,
	"updatedAt" timestamp (3) NOT NULL,
	CONSTRAINT "workspace_limit_override_limits_check" CHECK (coalesce("workspace_limit_override"."maxApiRequests", 0) >= 0 and coalesce("workspace_limit_override"."maxWebhookEvents", 0) >= 0 and coalesce("workspace_limit_override"."maxMediaStorage", 0) >= 0 and coalesce("workspace_limit_override"."maxMembers", 0) >= 0 and coalesce("workspace_limit_override"."maxAuthors", 0) >= 0)
);
--> statement-breakpoint
ALTER TABLE "workspace_limit_override" ADD CONSTRAINT "workspace_limit_override_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE cascade;