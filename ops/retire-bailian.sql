-- Run against the Cloud database with ON_ERROR_STOP. Preserve historical foreign keys.
BEGIN;
SET LOCAL lock_timeout='4s';
SELECT pg_advisory_xact_lock(hashtextextended('archived_models',0));
CREATE TEMP TABLE retired ON COMMIT DROP AS
 SELECT id FROM providers WHERE code='BAILIAN' OR left(code,8)='BAILIAN_';
CREATE TEMP TABLE retired_models ON COMMIT DROP AS
 SELECT id FROM models WHERE provider_id IN (SELECT id FROM retired) OR public_id LIKE 'bailian/%';
DO $$
BEGIN
 IF EXISTS (SELECT 1 FROM ai_requests WHERE provider_id IN (SELECT id FROM retired) AND status='RUNNING')
 THEN RAISE EXCEPTION 'Wait for active requests'; END IF;
 IF EXISTS (SELECT 1 FROM provider_accounts WHERE provider_id IN (SELECT id FROM retired))
 THEN RAISE EXCEPTION 'Review additional provider account credentials first'; END IF;
END $$;
UPDATE providers SET enabled=false, config='{}' WHERE id IN (SELECT id FROM retired);
UPDATE model_instances SET enabled=false WHERE provider_id IN (SELECT id FROM retired) OR model_id IN (SELECT id FROM retired_models);
UPDATE models SET enabled=false WHERE id IN (SELECT id FROM retired_models);
INSERT INTO system_settings(key,value) VALUES ('archived_models','{"ids":[]}')
 ON CONFLICT DO NOTHING;
UPDATE system_settings s SET updated_at=now(),value=jsonb_set(value,'{ids}',(
 SELECT coalesce(jsonb_agg(x),'[]') FROM (
 SELECT jsonb_array_elements_text(s.value->'ids') x UNION SELECT id::text FROM retired_models) t))
 WHERE key='archived_models';
WITH removed AS (DELETE FROM provider_credentials WHERE provider_id IN (SELECT id FROM retired) RETURNING provider_id)
INSERT INTO audit_logs(action,target_type,target_id,metadata)
 SELECT 'PROVIDER_CREDENTIAL_REMOVED','PROVIDER',provider_id::text,jsonb_build_object('reason','bailian_retired','archivedModels',(select count(*) from retired_models)) FROM removed;
UPDATE models m SET display_name='DeepSeek V4.1 Flash 1214'
 FROM providers p WHERE m.provider_id=p.id AND p.code='DEEPSEEK' AND m.public_id='deepseek/deepseek-flash' AND m.provider_model_id='deepseek-flash';
COMMIT;
