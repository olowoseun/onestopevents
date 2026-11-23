import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "roles" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"slug" varchar NOT NULL,
  	"description" varchar,
  	"is_system_role" boolean DEFAULT false,
  	"permissions_items_can_read" boolean DEFAULT false,
  	"permissions_items_can_create" boolean DEFAULT false,
  	"permissions_items_can_update_stock" boolean DEFAULT false,
  	"permissions_items_can_update_pricing" boolean DEFAULT false,
  	"permissions_items_can_delete" boolean DEFAULT false,
  	"permissions_bundles_can_read" boolean DEFAULT false,
  	"permissions_bundles_can_create" boolean DEFAULT false,
  	"permissions_bundles_can_update" boolean DEFAULT false,
  	"permissions_bundles_can_delete" boolean DEFAULT false,
  	"permissions_categories_can_read" boolean DEFAULT false,
  	"permissions_categories_can_create" boolean DEFAULT false,
  	"permissions_categories_can_update" boolean DEFAULT false,
  	"permissions_categories_can_delete" boolean DEFAULT false,
  	"permissions_maintenance_can_read" boolean DEFAULT false,
  	"permissions_maintenance_can_create" boolean DEFAULT false,
  	"permissions_maintenance_can_update" boolean DEFAULT false,
  	"permissions_maintenance_can_delete" boolean DEFAULT false,
  	"permissions_customers_can_read" boolean DEFAULT false,
  	"permissions_customers_can_create" boolean DEFAULT false,
  	"permissions_customers_can_update" boolean DEFAULT false,
  	"permissions_customers_can_delete" boolean DEFAULT false,
  	"permissions_bookings_can_read" boolean DEFAULT false,
  	"permissions_bookings_can_create" boolean DEFAULT false,
  	"permissions_bookings_can_edit_quote_details" boolean DEFAULT false,
  	"permissions_bookings_can_confirm_booking" boolean DEFAULT false,
  	"permissions_bookings_can_manage_dispatch" boolean DEFAULT false,
  	"permissions_bookings_can_delete" boolean DEFAULT false,
  	"permissions_analytics_can_view_dashboard" boolean DEFAULT false,
  	"permissions_analytics_can_view_revenue" boolean DEFAULT false,
  	"permissions_admin_security_can_manage_users" boolean DEFAULT false,
  	"permissions_admin_security_can_manage_roles" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "roles_id" integer;
  CREATE UNIQUE INDEX "roles_name_idx" ON "roles" USING btree ("name");
  CREATE UNIQUE INDEX "roles_slug_idx" ON "roles" USING btree ("slug");
  CREATE INDEX "roles_updated_at_idx" ON "roles" USING btree ("updated_at");
  CREATE INDEX "roles_created_at_idx" ON "roles" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_roles_fk" FOREIGN KEY ("roles_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_roles_id_idx" ON "payload_locked_documents_rels" USING btree ("roles_id");

  -- Built-in roles with their default matrices (frozen copy of SYSTEM_ROLES at this commit).
  INSERT INTO "roles" ("name", "slug", "description", "is_system_role",
    "permissions_items_can_read", "permissions_items_can_create", "permissions_items_can_update_stock",
    "permissions_items_can_update_pricing", "permissions_items_can_delete",
    "permissions_bundles_can_read", "permissions_bundles_can_create", "permissions_bundles_can_update", "permissions_bundles_can_delete",
    "permissions_categories_can_read", "permissions_categories_can_create", "permissions_categories_can_update", "permissions_categories_can_delete",
    "permissions_maintenance_can_read", "permissions_maintenance_can_create", "permissions_maintenance_can_update", "permissions_maintenance_can_delete",
    "permissions_customers_can_read", "permissions_customers_can_create", "permissions_customers_can_update", "permissions_customers_can_delete",
    "permissions_bookings_can_read", "permissions_bookings_can_create", "permissions_bookings_can_edit_quote_details",
    "permissions_bookings_can_confirm_booking", "permissions_bookings_can_manage_dispatch", "permissions_bookings_can_delete",
    "permissions_analytics_can_view_dashboard", "permissions_analytics_can_view_revenue",
    "permissions_admin_security_can_manage_users", "permissions_admin_security_can_manage_roles")
  VALUES
    ('Super Admin', 'super_admin', 'Full access to everything, including users, roles, pricing and hard deletes.', true,
      true, true, true, true, true,
      true, true, true, true,
      true, true, true, true,
      true, true, true, true,
      true, true, true, true,
      true, true, true, true, true, true,
      true, true,
      true, true),
    ('Warehouse Manager', 'warehouse_manager', 'Runs the warehouse: reads everything, adjusts stock, logs maintenance and moves bookings through dispatch and return. Cannot edit pricing or delete records.', true,
      true, false, true, false, false,
      true, false, false, false,
      true, false, false, false,
      true, true, true, false,
      true, false, false, false,
      true, false, false, false, true, false,
      true, false,
      false, false),
    ('Sales Agent', 'sales_agent', 'Manages customers and quotes: full customer CRUD, creates and confirms bookings. Cannot edit catalog stock or pricing, manage users, or delete confirmed bookings.', true,
      true, false, false, false, false,
      true, false, false, false,
      true, false, false, false,
      true, false, false, false,
      true, true, true, true,
      true, true, true, true, false, true,
      true, false,
      false, false);

  -- Move every user from the old enum column onto the matching role document.
  ALTER TABLE "users" ADD COLUMN "role_id" integer;
  UPDATE "users" SET "role_id" = "roles"."id" FROM "roles" WHERE "roles"."slug" = "users"."role"::text;
  ALTER TABLE "users" ALTER COLUMN "role_id" SET NOT NULL;
  ALTER TABLE "users" ADD CONSTRAINT "users_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "users_role_idx" ON "users" USING btree ("role_id");
  ALTER TABLE "users" DROP COLUMN "role";
  DROP TYPE "public"."enum_users_role";`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Users on custom roles fall back to sales_agent (the old column's default).
  await db.execute(sql`
   CREATE TYPE "public"."enum_users_role" AS ENUM('super_admin', 'warehouse_manager', 'sales_agent');
  ALTER TABLE "users" ADD COLUMN "role" "enum_users_role" DEFAULT 'sales_agent';
  UPDATE "users" SET "role" = CASE WHEN "roles"."slug" IN ('super_admin', 'warehouse_manager', 'sales_agent')
    THEN "roles"."slug"::"enum_users_role" ELSE 'sales_agent' END
    FROM "roles" WHERE "roles"."id" = "users"."role_id";
  ALTER TABLE "users" ALTER COLUMN "role" SET NOT NULL;
  ALTER TABLE "users" DROP CONSTRAINT "users_role_id_roles_id_fk";
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_roles_fk";
  DROP INDEX "users_role_idx";
  DROP INDEX "payload_locked_documents_rels_roles_id_idx";
  ALTER TABLE "users" DROP COLUMN "role_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "roles_id";
  DROP TABLE "roles" CASCADE;`)
}
