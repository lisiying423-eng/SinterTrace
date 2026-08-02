export interface PreparedStatement {
  bind(...values: unknown[]): PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
}

export interface D1Binding {
  prepare(query: string): PreparedStatement;
  batch(statements: PreparedStatement[]): Promise<unknown>;
}

declare global {
  var __SINTERTRACE_DB__: D1Binding | undefined;
}

export function getD1(): D1Binding {
  const database = globalThis.__SINTERTRACE_DB__;
  if (!database) throw new Error("D1 database binding DB is unavailable");
  return database;
}

let initialized = false;

export async function ensureSharedCasesSchema(database: D1Binding): Promise<void> {
  if (initialized) return;
  await database.batch([
    database.prepare(`CREATE TABLE IF NOT EXISTS shared_cases (
      id TEXT PRIMARY KEY NOT NULL,
      material TEXT NOT NULL,
      effective_status TEXT NOT NULL,
      final_temperature_c REAL,
      review_state TEXT NOT NULL,
      publication_status TEXT NOT NULL,
      curator_id TEXT NOT NULL,
      curator_name TEXT NOT NULL,
      source_sha256 TEXT NOT NULL,
      record_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`),
    database.prepare("CREATE INDEX IF NOT EXISTS idx_shared_cases_updated_at ON shared_cases (updated_at)"),
    database.prepare("CREATE INDEX IF NOT EXISTS idx_shared_cases_publication_updated ON shared_cases (publication_status, updated_at)"),
  ]);
  await database.prepare("PRAGMA optimize").run();
  initialized = true;
}
