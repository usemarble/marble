CREATE TABLE "agent_feedback" (
	"id" text PRIMARY KEY NOT NULL,
	"workspaceId" text NOT NULL,
	"userId" text,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"impact" text,
	"message" text NOT NULL,
	"task" text,
	"toolName" text,
	"error" text,
	"clientName" text,
	"clientVersion" text,
	"serverVersion" text,
	"status" text DEFAULT 'new' NOT NULL,
	"resolvedAt" timestamp (3),
	"createdAt" timestamp (3) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "public"."workspace"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "agent_feedback" ADD CONSTRAINT "agent_feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "agent_feedback_workspaceId_createdAt_idx" ON "agent_feedback" USING btree ("workspaceId","createdAt");--> statement-breakpoint
CREATE INDEX "agent_feedback_status_createdAt_idx" ON "agent_feedback" USING btree ("status","createdAt");