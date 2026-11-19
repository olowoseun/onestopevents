import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE INDEX "bookings_event_start_date_idx" ON "bookings" USING btree ("event_start_date");
  CREATE INDEX "bookings_event_end_date_idx" ON "bookings" USING btree ("event_end_date");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "bookings_event_start_date_idx";
  DROP INDEX "bookings_event_end_date_idx";`)
}
