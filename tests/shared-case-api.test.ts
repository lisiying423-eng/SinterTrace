import assert from "node:assert/strict";
import test from "node:test";
import { GET, POST } from "../app/api/cases/route.ts";
import type { D1Binding, PreparedStatement } from "../db/index.ts";
import { createExtractionRecord } from "../lib/contract.ts";
import type { ExtractionRecordV2 } from "../lib/domain.ts";
import { applyReviewAction } from "../lib/review.ts";
import { DEMO_REVIEWER, sharedCaseMetadata } from "../lib/shared-case.ts";

class MemoryStatement implements PreparedStatement {
  private values: unknown[] = [];
  private readonly database: MemoryD1;
  private readonly query: string;
  constructor(database: MemoryD1, query: string) {
    this.database = database;
    this.query = query;
  }
  bind(...values: unknown[]): PreparedStatement { this.values = values; return this; }
  async first<T>(): Promise<T | null> {
    if (!this.query.startsWith("SELECT created_at")) return null;
    const row = this.database.rows.get(String(this.values[0]));
    return (row ? { created_at: row.created_at, record_json: row.record_json } : null) as T | null;
  }
  async all<T>(): Promise<{ results?: T[] }> {
    if (!this.query.startsWith("SELECT record_json")) return { results: [] };
    return { results: [...this.database.rows.values()]
      .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
      .map((row) => ({ record_json: row.record_json })) as T[] };
  }
  async run(): Promise<unknown> {
    if (this.query.startsWith("INSERT INTO shared_cases")) {
      const [id, , , , , , , , , recordJson, createdAt, updatedAt] = this.values;
      this.database.rows.set(String(id), {
        created_at: String(createdAt), record_json: String(recordJson), updated_at: String(updatedAt),
      });
    }
    return {};
  }
}

class MemoryD1 implements D1Binding {
  rows = new Map<string, { created_at: string; record_json: string; updated_at: string }>();
  prepare(query: string): PreparedStatement { return new MemoryStatement(this, query); }
  async batch(statements: PreparedStatement[]): Promise<unknown> {
    await Promise.all(statements.map((statement) => statement.run()));
    return [];
  }
}

function queuedRecord(): ExtractionRecordV2 {
  const record = createExtractionRecord("api-case", "LiFePO4", "LiFePO4 was sintered at 700 and 800 °C.");
  assert.ok("machine" in record);
  assert.equal(record.review.state, "queued");
  return record;
}

test("shared-case API rejects unresolved records and round-trips reviewed records", async () => {
  globalThis.__SINTERTRACE_DB__ = new MemoryD1();
  const queued = queuedRecord();
  const rejected = await POST(new Request("http://localhost/api/cases", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record: queued }),
  }));
  assert.equal(rejected.status, 400);

  const resolved = applyReviewAction(
    applyReviewAction(queued, {
      type: "CLAIM", reviewer: DEMO_REVIEWER.id, at: "2026-08-02T05:00:00Z",
    }),
    {
      type: "RESOLVE_NOT_FOUND", reviewer: DEMO_REVIEWER.id, at: "2026-08-02T05:01:00Z",
      note: "The series does not identify one final temperature.",
    },
  );
  const created = await POST(new Request("http://localhost/api/cases", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record: resolved }),
  }));
  assert.equal(created.status, 201);
  const createdBody = await created.json() as { record: ExtractionRecordV2 };
  assert.equal(sharedCaseMetadata(createdBody.record)?.status, "approved");

  const listed = await GET();
  assert.equal(listed.status, 200);
  const listedBody = await listed.json() as { records: ExtractionRecordV2[] };
  assert.equal(listedBody.records.length, 1);
  assert.equal(listedBody.records[0].id, "api-case");
  assert.deepEqual(listedBody.records[0].machine, queued.machine);
});
