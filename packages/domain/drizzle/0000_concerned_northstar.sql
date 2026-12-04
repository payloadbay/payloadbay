CREATE TABLE "payloadbay"."admission" (
	"installation_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "admission_installation_id_user_id_pk" PRIMARY KEY("installation_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."admission_window_counter" (
	"organization_id" uuid NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"quantity" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "admission_window_counter_organization_id_window_start_window_end_pk" PRIMARY KEY("organization_id","window_start","window_end"),
	CONSTRAINT "admission_window_range" CHECK ("payloadbay"."admission_window_counter"."window_start" < "payloadbay"."admission_window_counter"."window_end"),
	CONSTRAINT "admission_window_nonnegative" CHECK ("payloadbay"."admission_window_counter"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."api_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"name" text NOT NULL,
	"permissions" text[] NOT NULL,
	"workspace_ids" uuid[],
	"personal" boolean DEFAULT false NOT NULL,
	"hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_token_hash" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"resource_id" text,
	"redacted_diff" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."auth_request_window" (
	"key" text PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "auth_request_window_count" CHECK ("payloadbay"."auth_request_window"."count">=0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."change_record" (
	"cursor" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payloadbay"."change_record_cursor_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."customer_onboarding" (
	"user_id" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."delivery_attempt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_id" uuid NOT NULL,
	"operation_id" text NOT NULL,
	"execution_attempt" integer NOT NULL,
	"generation" integer NOT NULL,
	"capacity_key" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"status_code" integer,
	"network_error" text,
	"response_digest" text,
	"response_body" "bytea",
	"duration_ms" integer
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."destination" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"http_config" jsonb NOT NULL,
	"secret_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"concurrency" integer DEFAULT 4 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "destination_project_name" UNIQUE("project_id","name"),
	CONSTRAINT "destination_id_project" UNIQUE("id","project_id"),
	CONSTRAINT "destination_concurrency" CHECK ("payloadbay"."destination"."concurrency" BETWEEN 1 AND 64)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."dispatch" (
	"execution_id" uuid NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"graphile_job_id" bigint,
	"job_key" text NOT NULL,
	"scheduled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claim_deadline_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dispatch_execution_id_generation_pk" PRIMARY KEY("execution_id","generation"),
	CONSTRAINT "dispatch_job_key" UNIQUE("job_key"),
	CONSTRAINT "dispatch_generation" CHECK ("payloadbay"."dispatch"."generation">0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."draft" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"shared_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "draft_endpoint_stage" UNIQUE("endpoint_id","stage"),
	CONSTRAINT "draft_stage" CHECK ("payloadbay"."draft"."stage" IN ('ingress','processing')),
	CONSTRAINT "draft_secret_bindings_object" CHECK (jsonb_typeof("payloadbay"."draft"."secret_bindings")='object')
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."email_settings" (
	"installation_id" uuid PRIMARY KEY NOT NULL,
	"channel_id" uuid,
	"branding" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."endpoint" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"ingress_key" text NOT NULL,
	"active_publication_id" uuid,
	"paused" boolean DEFAULT false NOT NULL,
	"priority" smallint DEFAULT 0 NOT NULL,
	"config_version" integer DEFAULT 1 NOT NULL,
	"deployment_mode" text DEFAULT 'self_hosted' NOT NULL,
	CONSTRAINT "endpoint_ingress_key" UNIQUE("ingress_key"),
	CONSTRAINT "endpoint_project_slug" UNIQUE("project_id","slug"),
	CONSTRAINT "endpoint_id_project" UNIQUE("id","project_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"original_body" "bytea" NOT NULL,
	"ingress_outcome" text DEFAULT 'accept' NOT NULL,
	"request_method" text DEFAULT 'POST' NOT NULL,
	"response_status" integer,
	"headers" jsonb NOT NULL,
	"content_type" text NOT NULL,
	"accepted_body" "bytea" NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"derived_from_event_id" uuid,
	CONSTRAINT "event_id_endpoint" UNIQUE("id","endpoint_id"),
	CONSTRAINT "event_id_publication" UNIQUE("id","publication_id"),
	CONSTRAINT "event_ingress_outcome" CHECK ("payloadbay"."event"."ingress_outcome" IN ('accept','reject','respondOnly','error'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."execution" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"publication_id" uuid NOT NULL,
	"replay_of_id" uuid,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempt_number" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"dispatch_generation" integer DEFAULT 1 NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_expiry" timestamp with time zone,
	"final_result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "execution_id_endpoint" UNIQUE("id","endpoint_id"),
	CONSTRAINT "execution_state" CHECK ("payloadbay"."execution"."state" IN ('queued','running','succeeded','retry_wait','failed_terminal')),
	CONSTRAINT "execution_generation" CHECK ("payloadbay"."execution"."dispatch_generation">0),
	CONSTRAINT "execution_max_attempts" CHECK ("payloadbay"."execution"."max_attempts" BETWEEN 1 AND 20)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."grant_record" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"role_preset" text NOT NULL,
	"permissions" text[] NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "grant_user_scope" UNIQUE("user_id","scope_type","scope_id"),
	CONSTRAINT "grant_scope_type" CHECK ("payloadbay"."grant_record"."scope_type" IN ('instance','organization','workspace','project')),
	CONSTRAINT "grant_role" CHECK ("payloadbay"."grant_record"."role_preset" IN ('owner','admin','operator','viewer','custom'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."ingress_diagnostic_budget" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"record_count" bigint DEFAULT 0 NOT NULL,
	"byte_count" bigint DEFAULT 0 NOT NULL,
	"omitted_count" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."ingress_policy" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid,
	"workspace_id" uuid,
	"project_id" uuid,
	"endpoint_id" uuid,
	"version" integer NOT NULL,
	"encrypted_policy" "bytea" NOT NULL,
	CONSTRAINT "ingress_policy_organization" UNIQUE("organization_id"),
	CONSTRAINT "ingress_policy_workspace" UNIQUE("workspace_id"),
	CONSTRAINT "ingress_policy_project" UNIQUE("project_id"),
	CONSTRAINT "ingress_policy_endpoint" UNIQUE("endpoint_id"),
	CONSTRAINT "ingress_policy_one_owner" CHECK (num_nonnulls("payloadbay"."ingress_policy"."organization_id","payloadbay"."ingress_policy"."workspace_id","payloadbay"."ingress_policy"."project_id","payloadbay"."ingress_policy"."endpoint_id")=1)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."ingress_rate_bucket" (
	"policy_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"counter_key" text NOT NULL,
	"endpoint_id" uuid,
	"policy_version" integer NOT NULL,
	"state" jsonb,
	CONSTRAINT "ingress_rate_bucket_policy_id_rule_id_counter_key_pk" PRIMARY KEY("policy_id","rule_id","counter_key")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."installation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"singleton" boolean DEFAULT true NOT NULL,
	"bootstrap_state" text DEFAULT 'pending' NOT NULL,
	"config_version" integer DEFAULT 1 NOT NULL,
	"deployment_mode" text DEFAULT 'self_hosted' NOT NULL,
	"worker_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "installation_singleton" UNIQUE("singleton"),
	CONSTRAINT "installation_deployment_mode" CHECK ("payloadbay"."installation"."deployment_mode" IN ('self_hosted','hosted')),
	CONSTRAINT "installation_singleton_true" CHECK ("payloadbay"."installation"."singleton"),
	CONSTRAINT "installation_bootstrap_state" CHECK ("payloadbay"."installation"."bootstrap_state" IN ('pending','complete'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."installation_configuration" (
	"installation_id" uuid PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"encrypted_settings" "bytea" NOT NULL,
	"oauth_authorities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."invitation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_digest" text NOT NULL,
	"grants" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"accepted_by" text,
	"newly_admitted" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '7 days' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invitation_token_digest_unique" UNIQUE("token_digest"),
	CONSTRAINT "invitation_state" CHECK ("payloadbay"."invitation"."state" IN ('pending','accepted','cancelled')),
	CONSTRAINT "invitation_scope" CHECK ("payloadbay"."invitation"."scope_type" IN ('instance','organization','workspace','project'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."managed_operation" (
	"execution_id" uuid NOT NULL,
	"operation_id" text NOT NULL,
	"input_digest" text NOT NULL,
	"destination_snapshot" jsonb NOT NULL,
	"state" text DEFAULT 'ready' NOT NULL,
	"generation" integer NOT NULL,
	"successful_attempt_id" uuid,
	"result" jsonb,
	CONSTRAINT "managed_operation_execution_id_operation_id_pk" PRIMARY KEY("execution_id","operation_id"),
	CONSTRAINT "managed_operation_state" CHECK ("payloadbay"."managed_operation"."state" IN ('ready','sending','succeeded','failed','uncertain'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."middleware_binding" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"code_revision_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"position" integer NOT NULL,
	"failure_policy" text NOT NULL,
	"override_policy" text NOT NULL,
	"origin_binding_id" uuid,
	"name" text DEFAULT 'Middleware' NOT NULL,
	"required_action" text DEFAULT 'retry' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"compiled_manifest" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"shared_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "middleware_required_action" CHECK ("payloadbay"."middleware_binding"."required_action" IN ('retry','fail')),
	CONSTRAINT "middleware_stage" CHECK ("payloadbay"."middleware_binding"."stage" IN ('ingress','processing')),
	CONSTRAINT "middleware_failure_policy" CHECK ("payloadbay"."middleware_binding"."failure_policy" IN ('required','optional')),
	CONSTRAINT "middleware_override_policy" CHECK ("payloadbay"."middleware_binding"."override_policy" IN ('allowed','forbidden'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_channel" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"active_revision_id" uuid,
	"origin_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channel_kind" CHECK ("payloadbay"."notification_channel"."kind" IN ('email','webhook')),
	CONSTRAINT "notification_channel_version" CHECK ("payloadbay"."notification_channel"."version">0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_channel_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"source" text NOT NULL,
	"compiled" jsonb NOT NULL,
	"shared_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_bindings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_channel_revision_version" UNIQUE("channel_id","version"),
	CONSTRAINT "notification_channel_revision_identity" UNIQUE("channel_id","id"),
	CONSTRAINT "notification_channel_revision_positive" CHECK ("payloadbay"."notification_channel_revision"."version">0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_dispatch" (
	"incident_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"user_id" text NOT NULL,
	"channel" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"platform_job_id" uuid,
	CONSTRAINT "notification_dispatch_incident_id_generation_user_id_channel_pk" PRIMARY KEY("incident_id","generation","user_id","channel"),
	CONSTRAINT "notification_dispatch_channel" CHECK (("payloadbay"."notification_dispatch"."channel" IN ('inbox','smtp') OR "payloadbay"."notification_dispatch"."channel" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_incident" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"condition_key" text NOT NULL,
	"revision" text NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"severity" text NOT NULL,
	"status" text NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"redacted_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "notification_incident_status" CHECK ("payloadbay"."notification_incident"."status" IN ('active','resolved')),
	CONSTRAINT "notification_incident_severity" CHECK ("payloadbay"."notification_incident"."severity" IN ('info','warning','critical'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_recipient_state" (
	"incident_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"read_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	CONSTRAINT "notification_recipient_state_incident_id_user_id_pk" PRIMARY KEY("incident_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid,
	"workspace_id" uuid,
	"endpoint_id" uuid,
	"destination_id" uuid,
	"enabled" boolean DEFAULT false NOT NULL,
	"signal" text NOT NULL,
	"count" integer NOT NULL,
	"window_seconds" integer NOT NULL,
	"severity" text NOT NULL,
	"recovery_policy" text DEFAULT 'manual' NOT NULL,
	"cooldown_seconds" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "notification_rule_scope" CHECK (num_nonnulls("payloadbay"."notification_rule"."project_id","payloadbay"."notification_rule"."workspace_id")=1 AND ("payloadbay"."notification_rule"."workspace_id" IS NULL OR ("payloadbay"."notification_rule"."endpoint_id" IS NULL AND "payloadbay"."notification_rule"."destination_id" IS NULL))),
	CONSTRAINT "notification_rule_signal" CHECK ("payloadbay"."notification_rule"."signal" IN ('failed_operation','terminal_execution')),
	CONSTRAINT "notification_rule_count" CHECK ("payloadbay"."notification_rule"."count">0),
	CONSTRAINT "notification_rule_window" CHECK ("payloadbay"."notification_rule"."window_seconds">0),
	CONSTRAINT "notification_rule_severity" CHECK ("payloadbay"."notification_rule"."severity" IN ('info','warning','critical')),
	CONSTRAINT "notification_rule_cooldown" CHECK ("payloadbay"."notification_rule"."cooldown_seconds">=0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."notification_subscription" (
	"rule_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"channel" text NOT NULL,
	"channel_revision_id" uuid,
	"enabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "notification_subscription_rule_id_user_id_channel_pk" PRIMARY KEY("rule_id","user_id","channel"),
	CONSTRAINT "notification_subscription_channel" CHECK (("payloadbay"."notification_subscription"."channel" IN ('inbox','smtp') OR "payloadbay"."notification_subscription"."channel" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."organization" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_id_installation" UNIQUE("id","installation_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."organization_dispatch_turn" (
	"organization_id" uuid NOT NULL,
	"lane" text NOT NULL,
	"last_selected_at" timestamp with time zone DEFAULT 'epoch'::timestamptz NOT NULL,
	CONSTRAINT "organization_dispatch_turn_organization_id_lane_pk" PRIMARY KEY("organization_id","lane"),
	CONSTRAINT "organization_dispatch_lane" CHECK ("payloadbay"."organization_dispatch_turn"."lane" IN ('critical','bulk'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."organization_policy" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"limits" jsonb NOT NULL,
	"processing_concurrency" integer DEFAULT 4 NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_policy_version" CHECK ("payloadbay"."organization_policy"."version" > 0),
	CONSTRAINT "organization_policy_capacity" CHECK ("payloadbay"."organization_policy"."processing_concurrency" BETWEEN 0 AND 128)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."organization_policy_revision" (
	"organization_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_policy_revision_organization_id_version_pk" PRIMARY KEY("organization_id","version")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."organization_security" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"require_passkey" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."platform_job" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"generation" integer DEFAULT 1 NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expiry" timestamp with time zone,
	"lease_owner" text,
	"lease_expiry" timestamp with time zone,
	"encrypted_payload" "bytea" NOT NULL,
	"last_error" text,
	"job_key" text NOT NULL,
	"claim_deadline_at" timestamp with time zone DEFAULT now()+interval '30 seconds' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempt_number" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	CONSTRAINT "platform_job_key" UNIQUE("job_key"),
	CONSTRAINT "platform_job_state" CHECK ("payloadbay"."platform_job"."state" IN ('queued','running','succeeded','failed','expired')),
	CONSTRAINT "platform_job_max_attempts" CHECK ("payloadbay"."platform_job"."max_attempts" BETWEEN 1 AND 20)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."processing_attempt" (
	"execution_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"generation" integer NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"result" jsonb,
	CONSTRAINT "processing_attempt_execution_id_attempt_number_pk" PRIMARY KEY("execution_id","attempt_number"),
	CONSTRAINT "processing_attempt_state" CHECK ("payloadbay"."processing_attempt"."state" IN ('running','succeeded','retry_wait','failed_terminal','interrupted'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."project" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "project_id_workspace" UNIQUE("id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."publication" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"ingress_revision_id" uuid NOT NULL,
	"processing_revision_id" uuid NOT NULL,
	"effective_bindings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"shared_versions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"destination_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dependency_digest" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "publication_id_endpoint" UNIQUE("id","endpoint_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."publication_archive" (
	"publication_id" uuid PRIMARY KEY NOT NULL,
	"archived_by" text NOT NULL,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."receipt" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"ack_response_digest" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipt_event" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."replay_key" (
	"actor" text NOT NULL,
	"event_id" uuid NOT NULL,
	"key" text NOT NULL,
	"input_digest" text NOT NULL,
	"execution_id" uuid NOT NULL,
	CONSTRAINT "replay_key_actor_event_id_key_pk" PRIMARY KEY("actor","event_id","key")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."saved_script_test" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"encrypted_definition" "bytea" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."secret_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"encrypted_value" "bytea" NOT NULL,
	"key_id" text NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "secret_scope_name_version" UNIQUE("scope_type","scope_id","name","version")
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."shared_module_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope_type" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"source_digest" text NOT NULL,
	"bundle_digest" text NOT NULL,
	"origin_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."stage_revision" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stage" text NOT NULL,
	"body" text NOT NULL,
	"body_digest" text NOT NULL,
	"sdk_version" text NOT NULL,
	"bundle" text NOT NULL,
	"bundle_digest" text NOT NULL,
	"source_map" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stage_revision_stage" CHECK ("payloadbay"."stage_revision"."stage" IN ('ingress','processing','ingress_middleware','processing_middleware'))
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."usage_counter" (
	"organization_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"quantity" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_counter_organization_id_metric_pk" PRIMARY KEY("organization_id","metric"),
	CONSTRAINT "usage_counter_nonnegative" CHECK ("payloadbay"."usage_counter"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."usage_fact" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"workspace_id" uuid,
	"project_id" uuid,
	"metric" text NOT NULL,
	"source_key" text NOT NULL,
	"quantity" bigint DEFAULT 1 NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "usage_fact_source" UNIQUE("organization_id","metric","source_key"),
	CONSTRAINT "usage_fact_project_parent" CHECK ("payloadbay"."usage_fact"."project_id" IS NULL OR "payloadbay"."usage_fact"."workspace_id" IS NOT NULL),
	CONSTRAINT "usage_fact_positive" CHECK ("payloadbay"."usage_fact"."quantity" > 0),
	CONSTRAINT "usage_fact_key_length" CHECK (octet_length("payloadbay"."usage_fact"."source_key") BETWEEN 1 AND 256)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."usage_hour" (
	"organization_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"quantity" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "usage_hour_organization_id_metric_window_start_pk" PRIMARY KEY("organization_id","metric","window_start"),
	CONSTRAINT "usage_hour_nonnegative" CHECK ("payloadbay"."usage_hour"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payloadbay"."workspace" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"installation_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "workspace_id_organization" UNIQUE("id","organization_id")
);
--> statement-breakpoint
ALTER TABLE "payloadbay"."admission" ADD CONSTRAINT "admission_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."admission_window_counter" ADD CONSTRAINT "admission_window_counter_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."customer_onboarding" ADD CONSTRAINT "customer_onboarding_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."customer_onboarding" ADD CONSTRAINT "customer_onboarding_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "payloadbay"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."delivery_attempt" ADD CONSTRAINT "delivery_operation" FOREIGN KEY ("execution_id","operation_id") REFERENCES "payloadbay"."managed_operation"("execution_id","operation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."destination" ADD CONSTRAINT "destination_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "payloadbay"."project"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."dispatch" ADD CONSTRAINT "dispatch_execution_endpoint" FOREIGN KEY ("execution_id","endpoint_id") REFERENCES "payloadbay"."execution"("id","endpoint_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."draft" ADD CONSTRAINT "draft_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."email_settings" ADD CONSTRAINT "email_settings_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."email_settings" ADD CONSTRAINT "email_settings_channel_id_notification_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "payloadbay"."notification_channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."endpoint" ADD CONSTRAINT "endpoint_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "payloadbay"."project"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."endpoint" ADD CONSTRAINT "endpoint_active_publication" FOREIGN KEY ("active_publication_id","id") REFERENCES "payloadbay"."publication"("id","endpoint_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."event" ADD CONSTRAINT "event_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."event" ADD CONSTRAINT "event_derived_from_event_id_event_id_fk" FOREIGN KEY ("derived_from_event_id") REFERENCES "payloadbay"."event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."event" ADD CONSTRAINT "event_publication_endpoint" FOREIGN KEY ("publication_id","endpoint_id") REFERENCES "payloadbay"."publication"("id","endpoint_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."execution" ADD CONSTRAINT "execution_replay_of_id_execution_id_fk" FOREIGN KEY ("replay_of_id") REFERENCES "payloadbay"."execution"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."execution" ADD CONSTRAINT "execution_event_endpoint" FOREIGN KEY ("event_id","endpoint_id") REFERENCES "payloadbay"."event"("id","endpoint_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."execution" ADD CONSTRAINT "execution_publication_endpoint" FOREIGN KEY ("publication_id","endpoint_id") REFERENCES "payloadbay"."publication"("id","endpoint_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_diagnostic_budget" ADD CONSTRAINT "ingress_diagnostic_budget_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_policy" ADD CONSTRAINT "ingress_policy_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_policy" ADD CONSTRAINT "ingress_policy_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "payloadbay"."workspace"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_policy" ADD CONSTRAINT "ingress_policy_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "payloadbay"."project"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_policy" ADD CONSTRAINT "ingress_policy_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_rate_bucket" ADD CONSTRAINT "ingress_rate_bucket_policy_id_ingress_policy_id_fk" FOREIGN KEY ("policy_id") REFERENCES "payloadbay"."ingress_policy"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."ingress_rate_bucket" ADD CONSTRAINT "ingress_rate_bucket_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."installation_configuration" ADD CONSTRAINT "installation_configuration_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."invitation" ADD CONSTRAINT "invitation_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."managed_operation" ADD CONSTRAINT "managed_operation_execution_id_execution_id_fk" FOREIGN KEY ("execution_id") REFERENCES "payloadbay"."execution"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."managed_operation" ADD CONSTRAINT "managed_operation_successful_attempt_id_delivery_attempt_id_fk" FOREIGN KEY ("successful_attempt_id") REFERENCES "payloadbay"."delivery_attempt"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."middleware_binding" ADD CONSTRAINT "middleware_binding_code_revision_id_stage_revision_id_fk" FOREIGN KEY ("code_revision_id") REFERENCES "payloadbay"."stage_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."middleware_binding" ADD CONSTRAINT "middleware_binding_origin_binding_id_middleware_binding_id_fk" FOREIGN KEY ("origin_binding_id") REFERENCES "payloadbay"."middleware_binding"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_channel" ADD CONSTRAINT "notification_channel_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_channel" ADD CONSTRAINT "notification_channel_active_revision" FOREIGN KEY ("id","active_revision_id") REFERENCES "payloadbay"."notification_channel_revision"("channel_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_channel_revision" ADD CONSTRAINT "notification_channel_revision_channel_id_notification_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "payloadbay"."notification_channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_dispatch" ADD CONSTRAINT "notification_dispatch_incident_id_notification_incident_id_fk" FOREIGN KEY ("incident_id") REFERENCES "payloadbay"."notification_incident"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_dispatch" ADD CONSTRAINT "notification_dispatch_platform_job_id_platform_job_id_fk" FOREIGN KEY ("platform_job_id") REFERENCES "payloadbay"."platform_job"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_recipient_state" ADD CONSTRAINT "notification_recipient_state_incident_id_notification_incident_id_fk" FOREIGN KEY ("incident_id") REFERENCES "payloadbay"."notification_incident"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_rule" ADD CONSTRAINT "notification_rule_project_id_project_id_fk" FOREIGN KEY ("project_id") REFERENCES "payloadbay"."project"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_rule" ADD CONSTRAINT "notification_rule_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "payloadbay"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_rule" ADD CONSTRAINT "notification_rule_endpoint" FOREIGN KEY ("endpoint_id","project_id") REFERENCES "payloadbay"."endpoint"("id","project_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_rule" ADD CONSTRAINT "notification_rule_destination" FOREIGN KEY ("destination_id","project_id") REFERENCES "payloadbay"."destination"("id","project_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_subscription" ADD CONSTRAINT "notification_subscription_rule_id_notification_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "payloadbay"."notification_rule"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."notification_subscription" ADD CONSTRAINT "notification_subscription_channel_revision_id_notification_channel_revision_id_fk" FOREIGN KEY ("channel_revision_id") REFERENCES "payloadbay"."notification_channel_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."organization" ADD CONSTRAINT "organization_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."organization" ADD CONSTRAINT "organization_owner_admission" FOREIGN KEY ("installation_id","owner_user_id") REFERENCES "payloadbay"."admission"("installation_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."organization_dispatch_turn" ADD CONSTRAINT "organization_dispatch_turn_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."organization_policy" ADD CONSTRAINT "organization_policy_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."organization_policy_revision" ADD CONSTRAINT "organization_policy_revision_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."organization_security" ADD CONSTRAINT "organization_security_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."processing_attempt" ADD CONSTRAINT "processing_attempt_execution_id_execution_id_fk" FOREIGN KEY ("execution_id") REFERENCES "payloadbay"."execution"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."project" ADD CONSTRAINT "project_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "payloadbay"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."publication" ADD CONSTRAINT "publication_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."publication" ADD CONSTRAINT "publication_ingress_revision_id_stage_revision_id_fk" FOREIGN KEY ("ingress_revision_id") REFERENCES "payloadbay"."stage_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."publication" ADD CONSTRAINT "publication_processing_revision_id_stage_revision_id_fk" FOREIGN KEY ("processing_revision_id") REFERENCES "payloadbay"."stage_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."publication_archive" ADD CONSTRAINT "publication_archive_publication_id_publication_id_fk" FOREIGN KEY ("publication_id") REFERENCES "payloadbay"."publication"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."receipt" ADD CONSTRAINT "receipt_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "payloadbay"."event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."replay_key" ADD CONSTRAINT "replay_key_event_id_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "payloadbay"."event"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."replay_key" ADD CONSTRAINT "replay_key_execution_id_execution_id_fk" FOREIGN KEY ("execution_id") REFERENCES "payloadbay"."execution"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."saved_script_test" ADD CONSTRAINT "saved_script_test_endpoint_id_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "payloadbay"."endpoint"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."shared_module_revision" ADD CONSTRAINT "shared_module_revision_origin_revision_id_shared_module_revision_id_fk" FOREIGN KEY ("origin_revision_id") REFERENCES "payloadbay"."shared_module_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."usage_counter" ADD CONSTRAINT "usage_counter_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."usage_fact" ADD CONSTRAINT "usage_fact_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."usage_fact" ADD CONSTRAINT "usage_fact_workspace_organization" FOREIGN KEY ("workspace_id","organization_id") REFERENCES "payloadbay"."workspace"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."usage_fact" ADD CONSTRAINT "usage_fact_project_workspace" FOREIGN KEY ("project_id","workspace_id") REFERENCES "payloadbay"."project"("id","workspace_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."usage_hour" ADD CONSTRAINT "usage_hour_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "payloadbay"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."workspace" ADD CONSTRAINT "workspace_installation_id_installation_id_fk" FOREIGN KEY ("installation_id") REFERENCES "payloadbay"."installation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."workspace" ADD CONSTRAINT "workspace_organization_installation" FOREIGN KEY ("organization_id","installation_id") REFERENCES "payloadbay"."organization"("id","installation_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payloadbay"."workspace" ADD CONSTRAINT "workspace_owner_admission" FOREIGN KEY ("installation_id","owner_user_id") REFERENCES "payloadbay"."admission"("installation_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_request_window_expiry" ON "payloadbay"."auth_request_window" USING btree ("window_started_at");--> statement-breakpoint
CREATE INDEX "delivery_execution_history" ON "payloadbay"."delivery_attempt" USING btree ("execution_id","started_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "delivery_live_capacity" ON "payloadbay"."delivery_attempt" USING btree ("capacity_key") WHERE "payloadbay"."delivery_attempt"."ended_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "destination_one_default" ON "payloadbay"."destination" USING btree ("project_id") WHERE "payloadbay"."destination"."is_default";--> statement-breakpoint
CREATE INDEX "event_endpoint_time" ON "payloadbay"."event" USING btree ("endpoint_id","received_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "event_global_history" ON "payloadbay"."event" USING btree ("received_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "event_derived_parent" ON "payloadbay"."event" USING btree ("derived_from_event_id");--> statement-breakpoint
CREATE INDEX "execution_recovery" ON "payloadbay"."execution" USING btree ("state","due_at","lease_expiry");--> statement-breakpoint
CREATE INDEX "execution_event_history" ON "payloadbay"."execution" USING btree ("event_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "execution_replay_parent" ON "payloadbay"."execution" USING btree ("replay_of_id");--> statement-breakpoint
CREATE INDEX "grants_by_scope" ON "payloadbay"."grant_record" USING btree ("scope_type","scope_id","user_id");--> statement-breakpoint
CREATE INDEX "invitation_by_scope" ON "payloadbay"."invitation" USING btree ("scope_type","scope_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "active_notification_condition" ON "payloadbay"."notification_incident" USING btree ("condition_key","revision") WHERE "payloadbay"."notification_incident"."status"='active';--> statement-breakpoint
CREATE UNIQUE INDEX "organization_live_slug" ON "payloadbay"."organization" USING btree ("installation_id","slug") WHERE "payloadbay"."organization"."archived_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "project_live_slug" ON "payloadbay"."project" USING btree ("workspace_id","slug") WHERE "payloadbay"."project"."archived_at" IS NULL;--> statement-breakpoint
CREATE INDEX "replay_key_event" ON "payloadbay"."replay_key" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "replay_key_execution" ON "payloadbay"."replay_key" USING btree ("execution_id");--> statement-breakpoint
CREATE INDEX "usage_fact_by_organization_time" ON "payloadbay"."usage_fact" USING btree ("organization_id","occurred_at","metric");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_live_slug" ON "payloadbay"."workspace" USING btree ("organization_id","slug") WHERE "payloadbay"."workspace"."archived_at" IS NULL;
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
 IF identifier NOT IN ('process_event','platform_job') THEN RAISE EXCEPTION 'unsupported job type'; END IF;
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
 IF identifier NOT IN ('process_event','platform_job') THEN RAISE EXCEPTION 'unsupported job type'; END IF;
 job_flags:=CASE WHEN identifier='platform_job' AND priority>=1000 THEN ARRAY['maintenance'] WHEN identifier='platform_job' THEN ARRAY['platform'] WHEN priority<=0 THEN ARRAY['critical'] ELSE ARRAY['bulk'] END;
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

GRANT DELETE ON payloadbay.endpoint,payloadbay.draft,payloadbay.destination TO payloadbay_app;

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
