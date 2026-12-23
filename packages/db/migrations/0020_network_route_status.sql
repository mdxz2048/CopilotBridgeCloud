CREATE TABLE "network_route_status" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"mode" varchar(16) NOT NULL,
	"latency_ms" integer,
	"measured_at" timestamp with time zone NOT NULL,
	"reported_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "network_route_mode_valid" CHECK ("network_route_status"."mode" in ('direct','relay','https')),
	CONSTRAINT "network_route_latency_valid" CHECK (("network_route_status"."mode" = 'https' and "network_route_status"."latency_ms" is null) or ("network_route_status"."mode" in ('direct','relay') and "network_route_status"."latency_ms" is not null and "network_route_status"."latency_ms" >= 0))
);
--> statement-breakpoint
ALTER TABLE "network_route_status" ADD CONSTRAINT "network_route_status_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "network_route_status" ADD CONSTRAINT "network_route_status_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
