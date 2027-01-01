CREATE TABLE IF NOT EXISTS "remote_push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "remote_push_subscriptions" ADD CONSTRAINT "remote_push_subscriptions_session_id_remote_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."remote_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "remote_push_subscriptions" ADD CONSTRAINT "remote_push_subscriptions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "remote_push_session_endpoint_idx" ON "remote_push_subscriptions" USING btree ("session_id","endpoint");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "remote_push_device_idx" ON "remote_push_subscriptions" USING btree ("device_id");
