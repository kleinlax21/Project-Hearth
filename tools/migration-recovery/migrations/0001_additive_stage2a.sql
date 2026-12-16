ALTER TABLE "recurring_tasks" ADD COLUMN "interval_days" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD COLUMN "start_mode" varchar(20) DEFAULT 'date' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD COLUMN "start_date" timestamp;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD COLUMN "supply_product_id" uuid;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD COLUMN "supply_location_id" uuid;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD COLUMN "supply_quantity" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD COLUMN "threshold" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "task_occurrences" ADD COLUMN "household_id" uuid;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD CONSTRAINT "recurring_tasks_supply_product_fk" FOREIGN KEY ("supply_product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_tasks" ADD CONSTRAINT "recurring_tasks_supply_location_fk" FOREIGN KEY ("supply_location_id") REFERENCES "public"."locations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "task_occurrences_household_idx" ON "task_occurrences" USING btree ("household_id");