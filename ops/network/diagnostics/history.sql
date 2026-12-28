BEGIN;
CREATE SCHEMA IF NOT EXISTS network_diagnostics;
CREATE TABLE IF NOT EXISTS network_diagnostics.events (
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('route','attempt')),
  measured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  PRIMARY KEY (device_id, kind, measured_at)
);
CREATE INDEX IF NOT EXISTS events_retention ON network_diagnostics.events(received_at);
CREATE TABLE IF NOT EXISTS network_diagnostics.snapshots (
  sampled_at timestamptz NOT NULL DEFAULT now(),
  node_id text NOT NULL,
  device_id uuid REFERENCES public.devices(id) ON DELETE CASCADE,
  source_updated_at timestamptz,
  network jsonb NOT NULL,
  PRIMARY KEY (sampled_at, node_id)
);
CREATE INDEX IF NOT EXISTS snapshots_device ON network_diagnostics.snapshots(device_id,sampled_at);
CREATE TABLE IF NOT EXISTS network_diagnostics.gateway (
  device_id uuid NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  measured_at timestamptz NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (device_id,node_id,measured_at)
);
CREATE INDEX IF NOT EXISTS gateway_retention ON network_diagnostics.gateway(measured_at);
CREATE OR REPLACE FUNCTION network_diagnostics.capture() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'network_route_status' THEN
    INSERT INTO network_diagnostics.events(device_id,kind,measured_at,payload)
    VALUES (NEW.device_id,'route',NEW.measured_at,jsonb_build_object('mode',NEW.mode,'latencyMs',NEW.latency_ms))
    ON CONFLICT DO NOTHING;
  ELSE
    INSERT INTO network_diagnostics.events(device_id,kind,measured_at,payload)
    SELECT NEW.device_id,'attempt',to_timestamp((item->>'measuredAt')::double precision/1000),item
    FROM jsonb_array_elements(NEW.attempts) item
    WHERE (item->>'measuredAt')::bigint >= extract(epoch from now()-interval '7 days')*1000
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER capture_network_route AFTER INSERT OR UPDATE ON public.network_route_status
FOR EACH ROW EXECUTE FUNCTION network_diagnostics.capture();
CREATE OR REPLACE TRIGGER capture_network_attempt AFTER INSERT OR UPDATE ON public.network_attempt_history
FOR EACH ROW EXECUTE FUNCTION network_diagnostics.capture();
COMMIT;
