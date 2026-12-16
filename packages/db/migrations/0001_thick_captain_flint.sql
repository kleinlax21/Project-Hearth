-- Migration: 0001_thick_captain_flint
-- Stage 2A: Add threshold, recurring task fields, task_occurrences household_id

-- Add threshold column to stock_balances
ALTER TABLE "stock_balances" ADD COLUMN "threshold" integer NOT NULL DEFAULT 0;

-- Add recurring task fields to recurring_tasks
ALTER TABLE "recurring_tasks" ADD COLUMN "interval_days" integer NOT NULL DEFAULT 1;
ALTER TABLE "recurring_tasks" ADD COLUMN "start_mode" varchar(20) NOT NULL DEFAULT 'date';
ALTER TABLE "recurring_tasks" ADD COLUMN "start_date" timestamp;
ALTER TABLE "recurring_tasks" ADD COLUMN "supply_product_id" uuid;
ALTER TABLE "recurring_tasks" ADD COLUMN "supply_location_id" uuid;
ALTER TABLE "recurring_tasks" ADD COLUMN "supply_quantity" integer NOT NULL DEFAULT 1;

-- Add household_id column to task_occurrences
ALTER TABLE "task_occurrences" ADD COLUMN "household_id" uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000';

-- Add foreign keys for new recurring_tasks columns
ALTER TABLE "recurring_tasks" ADD CONSTRAINT "recurring_tasks_supply_product_fk" FOREIGN KEY ("supply_product_id") REFERENCES "public"."products"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
ALTER TABLE "recurring_tasks" ADD CONSTRAINT "recurring_tasks_supply_location_fk" FOREIGN KEY ("supply_location_id") REFERENCES "public"."locations"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- Add household_id FK to task_occurrences
ALTER TABLE "task_occurrences" ADD CONSTRAINT "task_occurrences_household_id_households_id_fk" FOREIGN KEY ("household_id") REFERENCES "public"."households"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- Add indexes for new columns
CREATE INDEX "task_occurrences_household_idx" ON "task_occurrences" USING btree ("household_id");