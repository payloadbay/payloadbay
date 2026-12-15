CREATE TABLE "payloadbay"."alert_channel" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"workspace_id" uuid,
	"name" text NOT NULL,
	"preset" text NOT NULL,
	"encrypted_url" "bytea",
	"url_host" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "alert_channel_scope" CHECK (num_nonnulls("payloadbay"."alert_channel"."project_id","payloadbay"."alert_channel"."workspace_id")=1),
	CONSTRAINT "alert_channel_preset" CHECK ("payloadbay"."alert_channel"."preset" IN ('slack','discord','teams','webhook')),
	CONSTRAINT "alert_channel_url" CHECK ("payloadbay"."alert_channel"."removed_at" IS NOT NULL OR "payloadbay"."alert_channel"."encrypted_url" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."secret_rotation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"old_version_id" uuid NOT NULL,
	"new_version_id" uuid NOT NULL,
	"old_valid_until" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payloadbay"."api_token" ADD COLUMN "key_prefix" text;--> statement-breakpoint
ALTER TABLE "payloadbay"."api_token" ADD COLUMN "key_last_four" text;--> statement-breakpoint
ALTER TABLE "payloadbay"."api_token" ADD COLUMN "last_used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_rule" ADD COLUMN "alert_channel_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_rule" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payloadbay"."publication" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "payloadbay"."secret_version" ADD COLUMN "created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payloadbay"."secret_version" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "payloadbay"."secret_version" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "payloadbay"."alert_channel" ADD CONSTRAINT "alert_channel_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "payloadbay"."project"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."alert_channel" ADD CONSTRAINT "alert_channel_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "payloadbay"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."secret_rotation" ADD CONSTRAINT "secret_rotation_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."secret_rotation" ADD CONSTRAINT "secret_rotation_old_version_id_secret_version_id_fk" FOREIGN KEY ("old_version_id") REFERENCES "payloadbay"."secret_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."secret_rotation" ADD CONSTRAINT "secret_rotation_new_version_id_secret_version_id_fk" FOREIGN KEY ("new_version_id") REFERENCES "payloadbay"."secret_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_channel_project" ON "payloadbay"."alert_channel" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "alert_channel_workspace" ON "payloadbay"."alert_channel" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "secret_rotation_endpoint" ON "payloadbay"."secret_rotation" USING btree ("endpoint_id","old_valid_until");--> statement-breakpoint
CREATE INDEX "secret_rotation_old_version" ON "payloadbay"."secret_rotation" USING btree ("old_version_id","old_valid_until");--> statement-breakpoint
CREATE INDEX "delivery_attempt_failed_recent" ON "payloadbay"."delivery_attempt" USING btree ("ended_at") WHERE "payloadbay"."delivery_attempt"."ended_at" IS NOT NULL AND ("payloadbay"."delivery_attempt"."network_error" IS NOT NULL OR "payloadbay"."delivery_attempt"."status_code"<200 OR "payloadbay"."delivery_attempt"."status_code">=300);--> statement-breakpoint
CREATE INDEX "processing_attempt_failed_recent" ON "payloadbay"."processing_attempt" USING btree ("ended_at") WHERE "payloadbay"."processing_attempt"."ended_at" IS NOT NULL AND "payloadbay"."processing_attempt"."state" IN ('retry_wait','failed_terminal','interrupted');
--> statement-breakpoint
-- Database behavior source: Drizzle owns all tables, keys, checks and indexes.
-- Map pre-organization alpha workspaces without changing their IDs or grants.
-- CI defers the new column's NOT NULL until this transactional backfill completes.
DO $$
DECLARE legacy record; operator_id text;
BEGIN
 FOR legacy IN SELECT id,installation_id,name,archived_at,owner_user_id FROM payloadbay.workspace WHERE organization_id IS NULL ORDER BY id FOR UPDATE LOOP
  SELECT a.user_id INTO operator_id FROM payloadbay.admission a
   WHERE a.user_id=legacy.owner_user_id AND a.installation_id=legacy.installation_id AND a.active;
  IF operator_id IS NULL THEN RAISE EXCEPTION 'Organization mapping requires the recorded workspace owner to be active'; END IF;
  INSERT INTO payloadbay.organization(id,installation_id,name,slug,owner_user_id,archived_at)
   VALUES(legacy.id,legacy.installation_id,legacy.name,'migrated-'||legacy.id::text,operator_id,legacy.archived_at);
  UPDATE payloadbay.workspace SET organization_id=legacy.id WHERE id=legacy.id;
 END LOOP;
END $$;

-- Preserve recorded bootstrap ownership without turning platform administration into customer membership.
INSERT INTO payloadbay.grant_record(user_id,scope_type,scope_id,role_preset,permissions)
 SELECT o.owner_user_id,'organization',o.id,'owner',g.permissions
 FROM payloadbay.organization o JOIN payloadbay.installation i ON i.id=o.installation_id
 JOIN payloadbay.grant_record g ON g.user_id=o.owner_user_id AND g.scope_type='instance' AND g.scope_id=o.installation_id AND g.role_preset='owner'
 JOIN payloadbay.admission a ON a.user_id=o.owner_user_id AND a.installation_id=o.installation_id AND a.active
 WHERE i.bootstrap_state='complete' AND o.archived_at IS NULL
 ON CONFLICT(user_id,scope_type,scope_id) DO NOTHING;

-- Resource ancestry is stable after creation; legacy NULL lineage can be backfilled.
CREATE OR REPLACE FUNCTION payloadbay.reject_resource_parent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE position integer;
BEGIN
 FOR position IN 0..TG_NARGS-1 LOOP
  IF (to_jsonb(OLD)->>TG_ARGV[position]) IS NOT NULL AND
   (to_jsonb(OLD)->>TG_ARGV[position]) IS DISTINCT FROM (to_jsonb(NEW)->>TG_ARGV[position])
   THEN RAISE EXCEPTION 'immutable resource parent'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS immutable_organization_parent ON payloadbay.organization;
CREATE TRIGGER immutable_organization_parent BEFORE UPDATE OF installation_id ON payloadbay.organization FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_resource_parent('installation_id');
DROP TRIGGER IF EXISTS immutable_workspace_parent ON payloadbay.workspace;
CREATE TRIGGER immutable_workspace_parent BEFORE UPDATE OF installation_id,organization_id ON payloadbay.workspace FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_resource_parent('installation_id','organization_id');
DROP TRIGGER IF EXISTS immutable_project_parent ON payloadbay.project;
CREATE TRIGGER immutable_project_parent BEFORE UPDATE OF workspace_id ON payloadbay.project FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_resource_parent('workspace_id');
DROP TRIGGER IF EXISTS immutable_endpoint_parent ON payloadbay.endpoint;
CREATE TRIGGER immutable_endpoint_parent BEFORE UPDATE OF project_id ON payloadbay.endpoint FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_resource_parent('project_id');

CREATE OR REPLACE FUNCTION payloadbay.reject_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF current_user='payloadbay_retention' AND TG_OP='DELETE'
    AND TG_TABLE_SCHEMA='payloadbay' AND TG_TABLE_NAME IN ('event','receipt') THEN
  RETURN OLD;
 END IF;
 -- Deleting an unused route removes its native publications: they run no code and nothing refers to them (events
 -- and executions keep a publication through foreign keys), so they are configuration, not history.
 -- Nested so the publication columns are only read when the trigger fires on publication.
 IF TG_OP='DELETE' AND TG_TABLE_SCHEMA='payloadbay' AND TG_TABLE_NAME='publication' THEN
  IF NOT EXISTS(SELECT 1 FROM payloadbay.stage_revision r WHERE r.id IN(OLD.ingress_revision_id,OLD.processing_revision_id) AND r.sdk_version<>'native')
     AND NOT EXISTS(SELECT 1 FROM payloadbay.publication_archive a WHERE a.publication_id=OLD.id) THEN
   RETURN OLD;
  END IF;
 END IF;
 RAISE EXCEPTION 'immutable history';
END $$;
DROP TRIGGER IF EXISTS immutable_stage ON payloadbay.stage_revision;
CREATE TRIGGER immutable_stage BEFORE UPDATE OR DELETE ON payloadbay.stage_revision FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_shared ON payloadbay.shared_module_revision;
CREATE TRIGGER immutable_shared BEFORE UPDATE OR DELETE ON payloadbay.shared_module_revision FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_publication ON payloadbay.publication;
CREATE TRIGGER immutable_publication BEFORE UPDATE OR DELETE ON payloadbay.publication FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_event ON payloadbay.event;
CREATE TRIGGER immutable_event BEFORE UPDATE OR DELETE ON payloadbay.event FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_receipt ON payloadbay.receipt;
CREATE TRIGGER immutable_receipt BEFORE UPDATE OR DELETE ON payloadbay.receipt FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_policy_revision ON payloadbay.organization_policy_revision;
CREATE TRIGGER immutable_policy_revision BEFORE UPDATE OR DELETE ON payloadbay.organization_policy_revision FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_usage ON payloadbay.usage_fact;
CREATE TRIGGER immutable_usage BEFORE UPDATE OR DELETE ON payloadbay.usage_fact FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();
DROP TRIGGER IF EXISTS immutable_audit ON payloadbay.audit;
CREATE TRIGGER immutable_audit BEFORE UPDATE OR DELETE ON payloadbay.audit FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();

-- Auth and queue schema are created through their supported migration APIs first.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='payloadbay_app') THEN CREATE ROLE payloadbay_app NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='payloadbay_worker') THEN CREATE ROLE payloadbay_worker NOLOGIN; END IF;
END $$;
REVOKE ALL ON SCHEMA payloadbay FROM PUBLIC;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
REVOKE ALL ON SCHEMA graphile_worker FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA payloadbay,auth,graphile_worker FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA payloadbay,graphile_worker FROM PUBLIC;
GRANT USAGE ON SCHEMA payloadbay,auth TO payloadbay_app;
GRANT USAGE ON SCHEMA payloadbay,graphile_worker TO payloadbay_worker;
GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA payloadbay TO payloadbay_app;
GRANT DELETE ON payloadbay.auth_request_window TO payloadbay_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA payloadbay TO payloadbay_worker;
REVOKE ALL ON payloadbay.schema_migration FROM payloadbay_app,payloadbay_worker;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA payloadbay TO payloadbay_app,payloadbay_worker;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA auth TO payloadbay_app;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA auth TO payloadbay_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA graphile_worker TO payloadbay_worker;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA graphile_worker TO payloadbay_worker;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graphile_worker TO payloadbay_worker;
-- Graphile's private queue tables enable RLS. The trusted worker needs scoped
-- data access, not global BYPASSRLS or ownership of either application schema.
DO $$
DECLARE queue_table text;
BEGIN
 FOREACH queue_table IN ARRAY ARRAY['_private_tasks','_private_jobs','_private_job_queues','_private_known_crontabs'] LOOP
  IF EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname='graphile_worker' AND c.relname=queue_table AND c.relrowsecurity) THEN
   EXECUTE format('DROP POLICY IF EXISTS payloadbay_worker_access ON graphile_worker.%I',queue_table);
   EXECUTE format('CREATE POLICY payloadbay_worker_access ON graphile_worker.%I FOR ALL TO payloadbay_worker USING (true) WITH CHECK (true)',queue_table);
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION payloadbay.enqueue(identifier text,payload json,run_at timestamptz,job_key text,priority smallint)
 RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE job_id bigint;
BEGIN
 IF identifier NOT IN ('process_event','forward_event','deliver','platform_job') THEN RAISE EXCEPTION 'unsupported job type'; END IF;
 SELECT (graphile_worker.add_job(identifier,payload,NULL,run_at,5,job_key,priority)).id INTO job_id;
 RETURN job_id;
END $$;
REVOKE ALL ON FUNCTION payloadbay.enqueue(text,json,timestamptz,text,smallint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payloadbay.enqueue(text,json,timestamptz,text,smallint) TO payloadbay_app,payloadbay_worker;

GRANT SELECT,INSERT,UPDATE,DELETE ON payloadbay.notification_subscription TO payloadbay_app,payloadbay_worker;

CREATE OR REPLACE FUNCTION payloadbay.enqueue(identifier text,payload json,run_at timestamptz,job_key text,priority smallint)
 RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE job_id bigint;job_flags text[];job_organization uuid;
BEGIN
 IF identifier NOT IN ('process_event','forward_event','deliver','platform_job') THEN RAISE EXCEPTION 'unsupported job type'; END IF;
 -- Deliveries and forwarding run in their own wide lane and carry no flags; the organization lanes only see process_event.
 job_flags:=CASE WHEN identifier IN ('forward_event','deliver') THEN ARRAY[]::text[] WHEN identifier='platform_job' AND priority>=1000 THEN ARRAY['maintenance'] WHEN identifier='platform_job' THEN ARRAY['platform'] WHEN priority<=0 THEN ARRAY['critical'] ELSE ARRAY['bulk'] END;
 IF identifier='process_event' THEN
  SELECT w.organization_id INTO job_organization FROM payloadbay.execution x JOIN payloadbay.endpoint e ON e.id=x.endpoint_id JOIN payloadbay.project p ON p.id=e.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE x.id=(payload->>'executionId')::uuid;
  IF job_organization IS NOT NULL THEN job_flags:=array_append(job_flags,'organization:'||job_organization::text); END IF;
 END IF;
 SELECT (graphile_worker.add_job(identifier,payload,NULL,run_at,5,job_key,priority,job_flags)).id INTO job_id;
 RETURN job_id;
END $$;

GRANT USAGE ON SCHEMA auth TO payloadbay_worker;
GRANT SELECT ON auth."user",auth.verification TO payloadbay_worker;
-- Serialize cursor allocation until transaction commit so SSE backfill cannot skip a later-committing earlier cursor.
CREATE OR REPLACE FUNCTION payloadbay.append_change(scope_type text,scope_id uuid,kind text,resource_id text,metadata jsonb DEFAULT '{}')
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE assigned bigint;
BEGIN
 IF scope_type NOT IN ('instance','organization','workspace','project') OR kind NOT IN ('event.recorded','event.accepted','events.pruned','execution.changed','attempt.completed','configuration.changed','health.changed','notification.changed') OR octet_length(resource_id)>128 OR jsonb_typeof(metadata)<>'object' OR octet_length(metadata::text)>8192 THEN RAISE EXCEPTION 'invalid change record';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('payloadbay:change-commit-order:v1',0));
 INSERT INTO payloadbay.change_record(scope_type,scope_id,kind,resource_id,metadata) VALUES(scope_type,scope_id,kind,resource_id,metadata) RETURNING cursor INTO assigned;
 PERFORM pg_notify('payloadbay_changes',assigned::text);
 RETURN assigned;
END $$;
REVOKE ALL ON FUNCTION payloadbay.append_change(text,uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION payloadbay.append_change(text,uuid,text,text,jsonb) TO payloadbay_app,payloadbay_worker;
REVOKE INSERT ON payloadbay.change_record FROM payloadbay_app,payloadbay_worker;

DROP TRIGGER IF EXISTS immutable_notification_channel_revision ON payloadbay.notification_channel_revision;
CREATE TRIGGER immutable_notification_channel_revision BEFORE UPDATE OR DELETE ON payloadbay.notification_channel_revision FOR EACH ROW EXECUTE FUNCTION payloadbay.reject_history_mutation();


-- Only this non-login function owner may bypass event/receipt DELETE guards.
-- No application/worker role receives membership in the owner role.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='payloadbay_retention') THEN
  CREATE ROLE payloadbay_retention NOLOGIN;
 END IF;
END $$;
GRANT USAGE,CREATE ON SCHEMA payloadbay TO payloadbay_retention;
GRANT SELECT ON payloadbay.event,payloadbay.receipt,payloadbay.execution,
 payloadbay.endpoint,payloadbay.project,payloadbay.workspace,payloadbay.organization,
 payloadbay.usage_fact,payloadbay.managed_operation,payloadbay.delivery_attempt,
 payloadbay.dispatch,payloadbay.replay_key TO payloadbay_retention;
GRANT DELETE ON payloadbay.event,payloadbay.receipt,payloadbay.execution,
 payloadbay.managed_operation,payloadbay.delivery_attempt,payloadbay.dispatch,
 payloadbay.replay_key TO payloadbay_retention;
-- PostgreSQL requires UPDATE privilege for row locking; the trigger still rejects UPDATE.
GRANT UPDATE(id) ON payloadbay.event TO payloadbay_retention;
GRANT UPDATE(successful_attempt_id) ON payloadbay.managed_operation TO payloadbay_retention;
GRANT EXECUTE ON FUNCTION payloadbay.append_change(text,uuid,text,text,jsonb) TO payloadbay_retention;

CREATE OR REPLACE FUNCTION payloadbay.retention_event_eligible(candidate_id uuid,cutoff timestamptz)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(
  SELECT 1 FROM payloadbay.event e
  JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id
  JOIN payloadbay.project p ON p.id=ep.project_id
  JOIN payloadbay.workspace w ON w.id=p.workspace_id
  WHERE e.id=candidate_id AND e.received_at<=cutoff
   AND (e.ingress_outcome<>'accept' OR EXISTS(
    SELECT 1 FROM payloadbay.execution x WHERE x.event_id=e.id
   ))
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.execution x WHERE x.event_id=e.id AND (
     x.state NOT IN ('succeeded','failed_terminal') OR NOT EXISTS(
      SELECT 1 FROM payloadbay.usage_fact f
      WHERE f.organization_id=w.organization_id
       AND f.metric=CASE WHEN x.state='succeeded' THEN 'execution.succeeded' ELSE 'execution.failed' END
       AND f.source_key=x.id::text AND f.occurred_at<=cutoff
     )
    )
   )
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.receipt r WHERE r.event_id=e.id AND r.accepted_at>cutoff
   )
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.managed_operation op
    JOIN payloadbay.execution x ON x.id=op.execution_id
    WHERE x.event_id=e.id AND op.state IN ('ready','sending','uncertain')
   )
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.delivery_attempt a
    JOIN payloadbay.execution x ON x.id=a.execution_id
    WHERE x.event_id=e.id AND a.ended_at IS NULL
   )
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.event child WHERE child.derived_from_event_id=e.id
   )
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.execution parent
    JOIN payloadbay.execution child ON child.replay_of_id=parent.id
    WHERE parent.event_id=e.id AND child.event_id<>e.id
   )
   AND NOT EXISTS(
    SELECT 1 FROM payloadbay.replay_key k
    JOIN payloadbay.execution x ON x.id=k.execution_id
    WHERE (k.event_id=e.id OR x.event_id=e.id) AND k.event_id<>x.event_id
   )
 );
$$;
REVOKE ALL ON FUNCTION payloadbay.retention_event_eligible(uuid,timestamptz) FROM PUBLIC,payloadbay_app,payloadbay_worker;
GRANT EXECUTE ON FUNCTION payloadbay.retention_event_eligible(uuid,timestamptz) TO payloadbay_retention;

CREATE OR REPLACE FUNCTION payloadbay.prune_expired_events(cutoff timestamptz,batch_size integer)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE selected uuid[]; affected_projects uuid[]; removed integer;
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN
  RAISE EXCEPTION 'retention requires read committed isolation';
 END IF;
 IF cutoff IS NULL OR NOT isfinite(cutoff)
    OR cutoff>statement_timestamp()-interval '24 hours'
    OR batch_size IS NULL OR batch_size<1 OR batch_size>200 THEN
  RAISE EXCEPTION 'invalid retention bounds';
 END IF;
 SELECT coalesce(array_agg(candidate.id),ARRAY[]::uuid[]) INTO selected FROM (
  SELECT e.id FROM payloadbay.event e
  WHERE e.received_at<=cutoff AND payloadbay.retention_event_eligible(e.id,cutoff)
  ORDER BY e.received_at,e.id LIMIT batch_size FOR UPDATE OF e SKIP LOCKED
 ) candidate;
 IF cardinality(selected)=0 THEN RETURN 0; END IF;

 -- A replay can commit between the selection snapshot and its event row lock.
 -- This separate statement sees that commit while locks prevent new replay work.
 SELECT coalesce(array_agg(e.id),ARRAY[]::uuid[]) INTO selected
 FROM payloadbay.event e
 WHERE e.id=ANY(selected) AND payloadbay.retention_event_eligible(e.id,cutoff);
 IF cardinality(selected)=0 THEN RETURN 0; END IF;

 SELECT array_agg(DISTINCT ep.project_id) INTO affected_projects
 FROM payloadbay.event e JOIN payloadbay.endpoint ep ON ep.id=e.endpoint_id
 WHERE e.id=ANY(selected);

 UPDATE payloadbay.managed_operation SET successful_attempt_id=NULL
 WHERE execution_id IN(SELECT id FROM payloadbay.execution WHERE event_id=ANY(selected));
 DELETE FROM payloadbay.delivery_attempt
 WHERE execution_id IN(SELECT id FROM payloadbay.execution WHERE event_id=ANY(selected));
 DELETE FROM payloadbay.managed_operation
 WHERE execution_id IN(SELECT id FROM payloadbay.execution WHERE event_id=ANY(selected));
 DELETE FROM payloadbay.dispatch
 WHERE execution_id IN(SELECT id FROM payloadbay.execution WHERE event_id=ANY(selected));
 DELETE FROM payloadbay.replay_key WHERE event_id=ANY(selected);
 DELETE FROM payloadbay.execution WHERE event_id=ANY(selected);
 DELETE FROM payloadbay.receipt WHERE event_id=ANY(selected);
 DELETE FROM payloadbay.event WHERE id=ANY(selected);
 GET DIAGNOSTICS removed=ROW_COUNT;
 PERFORM payloadbay.append_change('project',project_id,'events.pruned',project_id::text,'{}'::jsonb)
 FROM unnest(affected_projects) AS project_id;
 RETURN removed;
END $$;
ALTER FUNCTION payloadbay.prune_expired_events(timestamptz,integer) OWNER TO payloadbay_retention;
REVOKE CREATE ON SCHEMA payloadbay FROM payloadbay_retention;
REVOKE ALL ON FUNCTION payloadbay.prune_expired_events(timestamptz,integer) FROM PUBLIC,payloadbay_app;
GRANT EXECUTE ON FUNCTION payloadbay.prune_expired_events(timestamptz,integer) TO payloadbay_worker;

GRANT DELETE ON payloadbay.endpoint,payloadbay.draft,payloadbay.publication TO payloadbay_app;

GRANT DELETE ON payloadbay.saved_script_test TO payloadbay_app;

-- Serialize removal per user; a required enrollment cannot be removed by racing deletes.
CREATE OR REPLACE FUNCTION payloadbay.protect_required_passkey() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM 1 FROM auth."user" WHERE id=OLD."userId" FOR UPDATE;
 IF NOT EXISTS(SELECT 1 FROM auth.passkey WHERE "userId"=OLD."userId" AND id<>OLD.id)
 AND EXISTS(SELECT 1 FROM payloadbay.organization_security s JOIN payloadbay.organization o ON o.id=s.organization_id AND o.archived_at IS NULL JOIN payloadbay.grant_record g ON g.user_id=OLD."userId" AND cardinality(g.permissions)>0 AND ((g.scope_type='organization' AND g.scope_id=o.id) OR (g.scope_type='workspace' AND g.scope_id IN(SELECT id FROM payloadbay.workspace WHERE organization_id=o.id)) OR (g.scope_type='project' AND g.scope_id IN(SELECT p.id FROM payloadbay.project p JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE w.organization_id=o.id))) WHERE s.require_passkey)
 THEN RAISE EXCEPTION 'A passkey is required by your organization'; END IF;
 RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS required_passkey ON auth.passkey;
CREATE TRIGGER required_passkey BEFORE DELETE ON auth.passkey FOR EACH ROW EXECUTE FUNCTION payloadbay.protect_required_passkey();

GRANT SELECT("userId") ON auth.passkey TO payloadbay_worker;


GRANT SELECT,UPDATE ON payloadbay.ingress_diagnostic_budget TO payloadbay_retention;
CREATE OR REPLACE FUNCTION payloadbay.release_ingress_diagnostic_budget() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE organization uuid;
BEGIN
 IF OLD.ingress_outcome='accept' THEN RETURN OLD; END IF;
 SELECT w.organization_id INTO organization FROM payloadbay.endpoint e JOIN payloadbay.project p ON p.id=e.project_id JOIN payloadbay.workspace w ON w.id=p.workspace_id WHERE e.id=OLD.endpoint_id;
 UPDATE payloadbay.ingress_diagnostic_budget SET record_count=greatest(0,record_count-1),byte_count=greatest(0,byte_count-octet_length(OLD.original_body)-octet_length(OLD.headers::text)-octet_length(OLD.metadata::text)-1024) WHERE organization_id=organization;
 RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS release_ingress_diagnostic_budget ON payloadbay.event;
CREATE TRIGGER release_ingress_diagnostic_budget AFTER DELETE ON payloadbay.event FOR EACH ROW EXECUTE FUNCTION payloadbay.release_ingress_diagnostic_budget();

-- A Crane credential reaches its project's Crane targets through bindings (issue #118). Move each legacy
-- single-target credential into its project and one binding, then clear the legacy column so a later run of this
-- file never restores a binding that was removed since. Revoked legacy credentials get a project and no binding.
UPDATE payloadbay.runner_credential c SET project_id=g.project_id FROM payloadbay.target t JOIN payloadbay.target_group g ON g.id=t.group_id
 WHERE c.target_id=t.id AND c.project_id IS NULL;
INSERT INTO payloadbay.runner_credential_target(credential_id,target_id,project_id)
 SELECT c.id,c.target_id,c.project_id FROM payloadbay.runner_credential c WHERE c.target_id IS NOT NULL AND c.revoked_at IS NULL
 ON CONFLICT DO NOTHING;
UPDATE payloadbay.runner_credential SET target_id=NULL WHERE target_id IS NOT NULL AND project_id IS NOT NULL;
GRANT DELETE ON payloadbay.runner_credential_target TO payloadbay_app;
-- Leaving a place and deleting an account remove the person's own rows; the history they wrote stays.
GRANT DELETE ON payloadbay.grant_record,payloadbay.notification_recipient_state,payloadbay.customer_onboarding TO payloadbay_app;
