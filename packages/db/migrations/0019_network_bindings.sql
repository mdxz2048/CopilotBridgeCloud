CREATE TABLE "network_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL,
	"auth_version" integer NOT NULL,
	"key_fingerprint" text NOT NULL,
	"stable_node_id" text,
	"status" varchar(16) DEFAULT 'ENROLLING' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_status_valid" CHECK ("network_bindings"."status" in ('ENROLLING','BOUND','REVOKING','REVOKED')),
	CONSTRAINT "network_bound_node" CHECK ("network_bindings"."status" != 'BOUND' or nullif(trim("network_bindings"."stable_node_id"), '') is not null)
);
--> statement-breakpoint
CREATE TABLE "network_enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"binding_id" uuid NOT NULL,
	"challenge_hash" text NOT NULL,
	"controller_key_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "network_enrollments_binding_id_unique" UNIQUE("binding_id"),
	CONSTRAINT "network_enrollments_challenge_hash_unique" UNIQUE("challenge_hash"),
	CONSTRAINT "network_enrollments_controller_key_id_unique" UNIQUE("controller_key_id"),
	CONSTRAINT "network_expiry_valid" CHECK ("network_enrollments"."expires_at" > "network_enrollments"."created_at" and "network_enrollments"."expires_at" <= "network_enrollments"."created_at" + interval '5 minutes')
);
--> statement-breakpoint
CREATE TABLE "network_revocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"binding_id" uuid NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_revocations_binding_id_unique" UNIQUE("binding_id")
);
--> statement-breakpoint
ALTER TABLE "network_bindings" ADD CONSTRAINT "network_bindings_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_enrollments" ADD CONSTRAINT "network_enrollments_binding_id_network_bindings_id_fk" FOREIGN KEY ("binding_id") REFERENCES "public"."network_bindings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_revocations" ADD CONSTRAINT "network_revocations_binding_id_network_bindings_id_fk" FOREIGN KEY ("binding_id") REFERENCES "public"."network_bindings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "network_device_live_idx" ON "network_bindings" USING btree ("device_id") WHERE "network_bindings"."status" != 'REVOKED';--> statement-breakpoint
CREATE UNIQUE INDEX "network_node_idx" ON "network_bindings" USING btree ("stable_node_id");--> statement-breakpoint
CREATE INDEX "network_pending_expiry_idx" ON "network_enrollments" USING btree ("expires_at") WHERE "network_enrollments"."consumed_at" is null;--> statement-breakpoint
CREATE INDEX "network_revoke_due_idx" ON "network_revocations" USING btree ("next_attempt_at") WHERE "network_revocations"."completed_at" is null;--> statement-breakpoint
-- All device invalidations, including password reset and key rotation, share this transaction.
CREATE FUNCTION bridge_invalidate_network_device() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH invalidated AS (
    UPDATE network_bindings SET status = 'REVOKING', updated_at = now()
    WHERE device_id = OLD.id AND status IN ('ENROLLING','BOUND')
    RETURNING id
  )
  INSERT INTO network_revocations(binding_id)
    SELECT id FROM invalidated ON CONFLICT (binding_id) DO NOTHING;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER bridge_network_device_change
AFTER UPDATE OF status, auth_version, public_key_jwk, device_id, user_id ON devices
FOR EACH ROW WHEN (
  NEW.status IS DISTINCT FROM OLD.status OR NEW.auth_version IS DISTINCT FROM OLD.auth_version
  OR NEW.public_key_jwk IS DISTINCT FROM OLD.public_key_jwk OR NEW.device_id IS DISTINCT FROM OLD.device_id
  OR NEW.user_id IS DISTINCT FROM OLD.user_id
) EXECUTE FUNCTION bridge_invalidate_network_device();
