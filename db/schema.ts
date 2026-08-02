import { index, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sharedCases = sqliteTable("shared_cases", {
  id: text("id").primaryKey(),
  material: text("material").notNull(),
  effectiveStatus: text("effective_status").notNull(),
  finalTemperatureC: real("final_temperature_c"),
  reviewState: text("review_state").notNull(),
  publicationStatus: text("publication_status").notNull(),
  curatorId: text("curator_id").notNull(),
  curatorName: text("curator_name").notNull(),
  sourceSha256: text("source_sha256").notNull(),
  recordJson: text("record_json").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("idx_shared_cases_updated_at").on(table.updatedAt),
  index("idx_shared_cases_publication_updated").on(table.publicationStatus, table.updatedAt),
]);
