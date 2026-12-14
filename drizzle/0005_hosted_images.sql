CREATE TABLE "ai-thing_image_device" (
	"digest" text PRIMARY KEY NOT NULL,
	"code" text,
	"user_id" text,
	"expires" timestamp with time zone NOT NULL,
	CONSTRAINT "ai-thing_image_device_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "ai-thing_image_job" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"usage_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"payload" jsonb,
	"key" text,
	"provider_model" text,
	"created" timestamp with time zone DEFAULT now() NOT NULL,
	"updated" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai-thing_image_job" ADD CONSTRAINT "ai-thing_image_job_usage_id_ai-thing_generation_usage_id_fk" FOREIGN KEY ("usage_id") REFERENCES "public"."ai-thing_generation_usage"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "image_job_user_created" ON "ai-thing_image_job" USING btree ("user_id","created");--> statement-breakpoint
CREATE INDEX "image_job_status_updated" ON "ai-thing_image_job" USING btree ("status","updated");
--> statement-breakpoint
ALTER TABLE "ai-thing_image_device" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai-thing_image_job" ENABLE ROW LEVEL SECURITY;
