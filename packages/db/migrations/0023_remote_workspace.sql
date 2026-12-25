CREATE TABLE "remote_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL,
	"auth_version" integer NOT NULL,
	"code_hash" text NOT NULL,
	"browser_hash" text,
	"comparison" varchar(6),
	"browser_name" varchar(120),
	"state" varchar(16) DEFAULT 'OPEN' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remote_pairings_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "remote_pairings_browser_hash_unique" UNIQUE("browser_hash")
);
--> statement-breakpoint
CREATE TABLE "remote_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL,
	"auth_version" integer NOT NULL,
	"token_hash" text NOT NULL,
	"browser_name" varchar(120) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remote_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "remote_pairings" ADD CONSTRAINT "remote_pairings_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_sessions" ADD CONSTRAINT "remote_sessions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "remote_pairings_device_idx" ON "remote_pairings" USING btree ("device_id","expires_at");--> statement-breakpoint
CREATE INDEX "remote_pairings_expiry_idx" ON "remote_pairings" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "remote_sessions_device_idx" ON "remote_sessions" USING btree ("device_id","expires_at");--> statement-breakpoint
CREATE INDEX "remote_sessions_expiry_idx" ON "remote_sessions" USING btree ("expires_at");