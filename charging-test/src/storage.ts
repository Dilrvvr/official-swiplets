import { asc, desc, eq, getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/expo-sqlite/driver";
import {
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { openDatabaseSync } from "expo-sqlite";

import type { PowerProfile, PowerState } from "./power";

const records = sqliteTable("records", {
  id: integer().primaryKey(),
  name: text(),
  start: integer().notNull(),
  charger: text(),
  wireless: integer({ mode: "boolean" }).notNull(),
  maximumPower: real().notNull(),
  profiles: text({ mode: "json" }).$type<readonly PowerProfile[]>().notNull(),
  full: integer({ mode: "boolean" }).notNull(),
  startLevel: real().notNull(),
  endLevel: real().notNull(),
});

const samples = sqliteTable(
  "samples",
  {
    record: integer().notNull(),
    time: integer().notNull(),
    input: real(),
    voltage: real(),
    current: real(),
    profile: integer(),
    battery: real().notNull(),
    level: real().notNull(),
    temperature: real().notNull(),
  },
  (table) => [primaryKey({ columns: [table.record, table.time] })],
);

export type ChargeRecord = typeof records.$inferSelect;
export type Sample = Omit<typeof samples.$inferSelect, "record">;

const open = () => {
  const db = drizzle(
    openDatabaseSync("charging-test.db", { enableChangeListener: true }),
  );
  db.transaction(
    (transaction) => {
      transaction.run(sql`CREATE TABLE IF NOT EXISTS records (
        id INTEGER PRIMARY KEY, name TEXT, start INTEGER NOT NULL, charger TEXT, wireless INTEGER NOT NULL,
        maximumPower REAL NOT NULL, profiles TEXT NOT NULL, full INTEGER NOT NULL, startLevel REAL NOT NULL, endLevel REAL NOT NULL
      )`);
      transaction.run(sql`CREATE TABLE IF NOT EXISTS samples (
        record INTEGER NOT NULL, time INTEGER NOT NULL, input REAL, voltage REAL, current REAL, profile INTEGER,
        battery REAL NOT NULL, level REAL NOT NULL, temperature REAL NOT NULL,
        PRIMARY KEY (record, time)
      )`);
    },
    { behavior: "immediate" },
  );
  return db;
};

let opened: ReturnType<typeof open> | undefined;
const db = () => (opened ??= open());

export const isFull = ({ battery }: PowerState) =>
  battery.level === 1 && !battery.charging;

export const sampleOf = ({ time, battery, adapter }: PowerState): Sample => ({
  time,
  input: adapter?.input?.power ?? null,
  voltage: adapter?.input?.voltage ?? null,
  current: adapter?.input?.current ?? null,
  profile: adapter?.profile ?? null,
  battery: battery.power,
  level: battery.level,
  temperature: battery.temperature,
});

const chargerOf = (state: PowerState) => ({
  charger: state.adapter!.name ?? null,
  wireless: state.adapter!.wireless,
  maximumPower: state.adapter!.maximumPower,
  profiles: state.adapter!.profiles,
  full: isFull(state),
});

export const addRecord = (state: PowerState) =>
  db().transaction((transaction) => {
    const sample = sampleOf(state);
    const { id } = transaction
      .insert(records)
      .values({
        ...chargerOf(state),
        start: sample.time,
        startLevel: sample.level,
        endLevel: sample.level,
      })
      .returning({ id: records.id })
      .get();
    transaction
      .insert(samples)
      .values({ ...sample, record: id })
      .run();
    return id;
  });

export const addSample = (record: number, state: PowerState) =>
  db().transaction((transaction) => {
    const sample = sampleOf(state);
    transaction
      .insert(samples)
      .values({ ...sample, record })
      .onConflictDoUpdate({
        target: [samples.record, samples.time],
        set: sample,
      })
      .run();
    transaction
      .update(records)
      .set({ ...chargerOf(state), endLevel: sample.level })
      .where(eq(records.id, record))
      .run();
  });

export const allRecords = () =>
  db().select().from(records).orderBy(desc(records.id));

const { record: _, ...columns } = getTableColumns(samples);

export const samplesOf = (record: number) =>
  db()
    .select(columns)
    .from(samples)
    .where(eq(samples.record, record))
    .orderBy(asc(samples.time));

const curveStepMs = 2 * 60_000;

/** The power of every record over time, in points far enough apart for a thumbnail. */
export const curves = () =>
  db()
    .select({
      record: samples.record,
      time: sql<number>`max(${samples.time}) - ${records.start}`,
      power: sql<number>`avg(coalesce(${samples.input}, ${samples.battery}))`,
    })
    .from(samples)
    .innerJoin(records, eq(records.id, samples.record))
    .groupBy(
      samples.record,
      sql`(${samples.time} - ${records.start}) / ${curveStepMs}`,
    )
    .orderBy(asc(samples.record), asc(samples.time))
    .all();

export const renameRecord = (id: number, name: string | null) =>
  db().update(records).set({ name }).where(eq(records.id, id)).run();

/** A record needs two samples to have a duration. */
export const isRecorded = (id: number) =>
  samplesOf(id).limit(2).all().length > 1;

export const deleteRecord = (id: number) =>
  db().transaction((transaction) => {
    transaction.delete(samples).where(eq(samples.record, id)).run();
    transaction.delete(records).where(eq(records.id, id)).run();
  });
