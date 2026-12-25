import type { Point } from "@swipt/api";
import { desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/expo-sqlite/driver";
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { openDatabaseSync } from "expo-sqlite";

const records = sqliteTable("records", {
  id: integer().primaryKey(),
  app: text().notNull(),
  time: integer().notNull(),
  quick: integer({ mode: "boolean" }).notNull(),
  ms: integer().notNull(),
});

const buttons = sqliteTable("buttons", {
  layout: text().primaryKey(),
  x: real().notNull(),
  y: real().notNull(),
});

export type RecordRow = typeof records.$inferSelect;
export type NewRecord = typeof records.$inferInsert;

const open = () => {
  const db = drizzle(
    openDatabaseSync("deny-paste.db", { enableChangeListener: true }),
  );
  db.transaction(
    (transaction) => {
      const current = transaction.all(
        sql`SELECT 1 FROM pragma_table_info('records') WHERE name = 'quick'`,
      );
      if (current.length === 0) {
        transaction.run(sql`DROP TABLE IF EXISTS records`);
      }
      transaction.run(sql`CREATE TABLE IF NOT EXISTS records (
        id INTEGER PRIMARY KEY, app TEXT NOT NULL, time INTEGER NOT NULL, quick INTEGER NOT NULL, ms INTEGER NOT NULL
      )`);
      transaction.run(
        sql`CREATE TABLE IF NOT EXISTS buttons (layout TEXT PRIMARY KEY, x REAL NOT NULL, y REAL NOT NULL)`,
      );
    },
    { behavior: "immediate" },
  );
  return db;
};

let opened: ReturnType<typeof open> | undefined;
const db = () => (opened ??= open());

export const latestRecords = () =>
  db().select().from(records).orderBy(desc(records.time), desc(records.id));

export const recordedApps = () =>
  db().selectDistinct({ app: records.app }).from(records).all();

const recordLimit = 2_000;

export const appendRecord = (record: NewRecord) => {
  db().transaction((tx) => {
    tx.insert(records).values(record).run();
    tx.run(
      sql`DELETE FROM records WHERE id <= (SELECT max(id) FROM records) - ${recordLimit}`,
    );
  });
};

export const readButton = (layout: string): Point | undefined => {
  const row = db()
    .select()
    .from(buttons)
    .where(eq(buttons.layout, layout))
    .get();
  return row && [row.x, row.y];
};

export const writeButton = (layout: string, [x, y]: Point) =>
  db()
    .insert(buttons)
    .values({ layout, x, y })
    .onConflictDoUpdate({ target: buttons.layout, set: { x, y } })
    .run();
