import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const item = n => `CREATE TABLE ${n}(id TEXT PRIMARY KEY, trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE, sort REAL NOT NULL DEFAULT 0,
  data TEXT NOT NULL CHECK(json_valid(data)), created TEXT NOT NULL, updated TEXT NOT NULL) STRICT; CREATE INDEX ${n}_trip ON ${n}(trip_id);`;
export const ITEM_TABLES = ['travellers', 'cities', 'transport', 'stays', 'activities', 'budget_items', 'expenses', 'checklist', 'documents'];

// Append new steps only. Never edit a released step: existing databases have already run it.
export const MIGRATIONS = [
  `CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
   CREATE TABLE trips(id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN('idea','planning','booked','completed')), archived INTEGER NOT NULL DEFAULT 0,
     data TEXT NOT NULL CHECK(json_valid(data)), plan TEXT NOT NULL CHECK(json_valid(plan)), created TEXT NOT NULL, updated TEXT NOT NULL) STRICT;
   ${ITEM_TABLES.map(item).join('\n')}
   CREATE TABLE price_series(id TEXT PRIMARY KEY, trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE, option_type TEXT NOT NULL CHECK(option_type IN('transport','stay')),
     option_id TEXT NOT NULL, context TEXT NOT NULL, reason TEXT NOT NULL, created TEXT NOT NULL) STRICT;
   CREATE INDEX series_opt ON price_series(option_id);
   CREATE TABLE price_records(id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, series_id TEXT NOT NULL REFERENCES price_series(id) ON DELETE CASCADE, trip_id TEXT NOT NULL, option_id TEXT NOT NULL,
     at TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN('price','unavailable')), label TEXT NOT NULL CHECK(label IN('Manual','Live','Estimate')), source TEXT NOT NULL, currency TEXT NOT NULL,
     amount REAL, low REAL, high REAL, breakdown TEXT NOT NULL CHECK(json_valid(breakdown)), note TEXT NOT NULL DEFAULT '', fx_rate REAL, fx_to TEXT, fx_date TEXT, fx_source TEXT,
     CHECK(kind='unavailable' OR (amount IS NOT NULL AND amount>=0))) STRICT;
   CREATE INDEX records_opt ON price_records(option_id);
   CREATE TRIGGER price_no_update BEFORE UPDATE ON price_records BEGIN SELECT RAISE(ABORT,'price records are never changed'); END;
   CREATE TRIGGER price_no_delete BEFORE DELETE ON price_records WHEN EXISTS(SELECT 1 FROM transport WHERE id=OLD.option_id) OR EXISTS(SELECT 1 FROM stays WHERE id=OLD.option_id)
     BEGIN SELECT RAISE(ABORT,'price records are never deleted while the option exists'); END;
   CREATE TABLE price_voids(record_id TEXT PRIMARY KEY REFERENCES price_records(id) ON DELETE CASCADE, reason TEXT NOT NULL, at TEXT NOT NULL) STRICT;
   CREATE TABLE itineraries(id TEXT PRIMARY KEY, trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE, name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created TEXT NOT NULL,
     is_final INTEGER NOT NULL DEFAULT 0, snapshot TEXT NOT NULL CHECK(json_valid(snapshot))) STRICT;
   CREATE TRIGGER itinerary_frozen BEFORE UPDATE OF snapshot, created ON itineraries BEGIN SELECT RAISE(ABORT,'saved itineraries are frozen'); END;
   CREATE TABLE plan_history(trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE, stack TEXT NOT NULL CHECK(stack IN('undo','redo')), seq INTEGER NOT NULL, plan TEXT NOT NULL, PRIMARY KEY(trip_id,stack,seq)) STRICT;
   CREATE TABLE library(id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN('traveller','city','baggage')), name TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), updated TEXT NOT NULL) STRICT;
   CREATE TABLE fx_rates(date TEXT NOT NULL, base TEXT NOT NULL, quote TEXT NOT NULL, rate REAL NOT NULL CHECK(rate>0), source TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(date,base,quote)) STRICT;
   CREATE TABLE cache(key TEXT PRIMARY KEY, value TEXT NOT NULL, at TEXT NOT NULL) STRICT;`,
];
export const SCHEMA_VERSION = MIGRATIONS.length;

export function openDb(file) {
  const d = new DatabaseSync(file);
  d.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;');
  return d;
}
const versionOf = d => d.prepare('PRAGMA user_version').get().user_version;
export function migrate(d, beforeUpgrade) {
  const v = versionOf(d);
  if (v > SCHEMA_VERSION) throw new Error(`This data was made by a newer version of the app (data version ${v}, app supports ${SCHEMA_VERSION}). Update the app first.`);
  if (v < SCHEMA_VERSION && v > 0) beforeUpgrade?.(v);
  for (let i = v; i < SCHEMA_VERSION; i++) {
    d.exec('BEGIN IMMEDIATE');
    try { d.exec(MIGRATIONS[i]); d.exec(`PRAGMA user_version=${i + 1}`); d.exec('COMMIT'); } catch (e) { d.exec('ROLLBACK'); throw e; }
  }
}
export class Db {
  constructor(dir) {
    this.dir = dir; this.file = path.join(dir, 'planner.db'); this.files = path.join(dir, 'attachments'); this.backups = path.join(dir, 'backups');
    for (const p of [dir, this.files, this.backups]) fs.mkdirSync(p, { recursive: true });
    this.open();
  }
  open() {
    this.d = openDb(this.file); this.cache = new Map(); this.depth = 0;
    migrate(this.d, v => this.snapshotTo(path.join(this.backups, `before-upgrade-v${v}-${stamp()}.db`)));
  }
  close() { this.cache.clear(); this.d.close(); }
  stmt(sql) { let s = this.cache.get(sql); if (!s) this.cache.set(sql, s = this.d.prepare(sql)); return s; }
  all(sql, ...a) { return this.stmt(sql).all(...a); }
  get(sql, ...a) { return this.stmt(sql).get(...a); }
  run(sql, ...a) { return this.stmt(sql).run(...a); }
  tx(fn) {
    if (this.depth) return fn();
    this.d.exec('BEGIN IMMEDIATE'); this.depth++;
    try { const r = fn(); this.d.exec('COMMIT'); return r; } catch (e) { this.d.exec('ROLLBACK'); throw e; } finally { this.depth--; }
  }
  // A consistent copy, safe while the app is running.
  snapshotTo(file) { fs.rmSync(file, { force: true }); this.d.prepare('VACUUM INTO ?').run(file); }
  dailyBackup(keep = 14) {
    const f = path.join(this.backups, `auto-${new Date().toISOString().slice(0, 10)}.db`);
    if (!fs.existsSync(f)) this.snapshotTo(f);
    const old = fs.readdirSync(this.backups).filter(x => /^auto-.*\.db$/.test(x)).sort();
    for (const x of old.slice(0, Math.max(0, old.length - keep))) fs.rmSync(path.join(this.backups, x));
  }
}
export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
