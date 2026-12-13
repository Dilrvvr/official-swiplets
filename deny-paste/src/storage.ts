import { desc, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/expo-sqlite/driver";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { openDatabaseSync } from "expo-sqlite";

const records = sqliteTable("records", {
  id: integer().primaryKey(),
  app: text().notNull(),
  time: integer().notNull(),
  method: text({
    enum: ["directTap", "pressButton", "textRecognition"],
  }).notNull(),
  waitMs: integer("wait_ms").notNull(),
  locateMs: integer("locate_ms").notNull(),
  tapMs: integer("tap_ms").notNull(),
});

export type RecordRow = typeof records.$inferSelect;

const open = () => {
  const db = drizzle(
    openDatabaseSync("deny-paste.db", { enableChangeListener: true }),
  );
  db.run(sql`CREATE TABLE IF NOT EXISTS records (
    id INTEGER PRIMARY KEY, app TEXT NOT NULL, time INTEGER NOT NULL, method TEXT NOT NULL,
    wait_ms INTEGER NOT NULL, locate_ms INTEGER NOT NULL, tap_ms INTEGER NOT NULL
  )`);
  return db;
};

let opened: ReturnType<typeof open> | undefined;
const db = () => (opened ??= open());

export const latestRecords = () =>
  db().select().from(records).orderBy(desc(records.time), desc(records.id));

export const recordedApps = () =>
  db().selectDistinct({ app: records.app }).from(records).all();

const recordLimit = 2_000;

export const appendRecord = (record: typeof records.$inferInsert) => {
  db().transaction((tx) => {
    tx.insert(records).values(record).run();
    tx.run(
      sql`DELETE FROM records WHERE id <= (SELECT max(id) FROM records) - ${recordLimit}`,
    );
  });
};
