CREATE TABLE "ios_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_hash" text NOT NULL,
	"encrypted_udid" jsonb NOT NULL,
	"team" text,
	"revoked" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ios_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"team" text NOT NULL,
	"bundle" text NOT NULL,
	"version" text NOT NULL,
	"build" integer NOT NULL,
	"device_hashes" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"sha256" text NOT NULL,
	"ipa" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ios_artifacts_sha256_unique" UNIQUE("sha256")
);
--> statement-breakpoint
CREATE TABLE "ios_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trace" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"desktop_id" uuid,
	"application" uuid,
	"at" timestamp with time zone NOT NULL,
	"operation" text NOT NULL,
	"step" text NOT NULL,
	"result" text NOT NULL,
	"detail" text NOT NULL,
	"version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ios_applications" ADD CONSTRAINT "ios_applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ios_events" ADD CONSTRAINT "ios_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ios_applicant_device" ON "ios_applications" USING btree ("user_id","device_hash");--> statement-breakpoint
CREATE INDEX "ios_events_received" ON "ios_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ios_events_trace" ON "ios_events" USING btree ("user_id","trace");