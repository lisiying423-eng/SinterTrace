import { createV2Export, parseV2Export, serializeV2Export } from "../../../lib/contract.ts";
import type { ExtractionRecordV2 } from "../../../lib/domain.ts";
import { effectiveDecision } from "../../../lib/review.ts";
import {
  SHARED_CASE_EXTENSION_KEY,
  prepareReopenedSharedCase,
  prepareSharedCase,
  sharedCaseMetadata,
} from "../../../lib/shared-case.ts";
import { ensureSharedCasesSchema, getD1 } from "../../../db/index.ts";

export const dynamic = "force-dynamic";

interface SharedCaseRow {
  record_json: string;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function parseIncomingRecord(value: unknown, at: string): ExtractionRecordV2 {
  const candidate = value && typeof value === "object" && "record" in value
    ? (value as { record: unknown }).record
    : null;
  const wrapper = {
    contract: "sintertrace.extraction",
    schemaVersion: "2.0.0",
    exportedAt: at,
    records: candidate ? [candidate] : [],
    extensions: {},
  };
  const parsed = parseV2Export(JSON.stringify(wrapper));
  if (parsed.records.length !== 1) throw new Error("请求中必须包含一条完整 V2 案例记录。");
  return parsed.records[0];
}

export async function GET(): Promise<Response> {
  try {
    const database = getD1();
    await ensureSharedCasesSchema(database);
    const result = await database.prepare(
      "SELECT record_json FROM shared_cases ORDER BY updated_at DESC LIMIT 50",
    ).all<SharedCaseRow>();
    const records = (result.results ?? []).map((row) => {
      const parsed = parseV2Export(row.record_json);
      if (parsed.records.length !== 1) throw new Error("共享案例记录损坏");
      return parsed.records[0];
    });
    return json({ records });
  } catch (cause) {
    return json({ error: cause instanceof Error ? cause.message : "共享案例库暂不可用。" }, 503);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const now = new Date().toISOString();
    const incoming = parseIncomingRecord(await request.json(), now);
    const database = getD1();
    await ensureSharedCasesSchema(database);
    const existing = await database.prepare("SELECT created_at, record_json FROM shared_cases WHERE id = ?")
      .bind(incoming.id)
      .first<{ created_at: string; record_json: string }>();
    const extensions = { ...incoming.extensions };
    delete extensions[SHARED_CASE_EXTENSION_KEY];
    const trustedPrevious = existing
      ? sharedCaseMetadata(parseV2Export(existing.record_json).records[0])
      : null;
    const sanitized: ExtractionRecordV2 = {
      ...incoming,
      extensions: trustedPrevious
        ? { ...extensions, [SHARED_CASE_EXTENSION_KEY]: trustedPrevious }
        : extensions,
    };
    const record = sanitized.review.state === "resolved"
      ? prepareSharedCase(sanitized, now)
      : existing && trustedPrevious
        ? prepareReopenedSharedCase(sanitized, now)
        : (() => { throw new Error("只有已完成人工复核的案例才能加入共享案例库。"); })();
    const metadata = sharedCaseMetadata(record)!;
    const decision = effectiveDecision(record);
    const recordJson = serializeV2Export(createV2Export([record], now));
    await database.prepare(`INSERT INTO shared_cases (
      id, material, effective_status, final_temperature_c, review_state,
      publication_status, curator_id, curator_name, source_sha256,
      record_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      material = excluded.material,
      effective_status = excluded.effective_status,
      final_temperature_c = excluded.final_temperature_c,
      review_state = excluded.review_state,
      publication_status = excluded.publication_status,
      curator_id = excluded.curator_id,
      curator_name = excluded.curator_name,
      source_sha256 = excluded.source_sha256,
      record_json = excluded.record_json,
      updated_at = excluded.updated_at`)
      .bind(
        record.id,
        record.machine.analysis.targetMaterial,
        decision.status,
        decision.finalTemperatureC,
        record.review.state,
        metadata.status,
        metadata.curatorId,
        metadata.curatorName,
        record.machine.sourceSha256,
        recordJson,
        existing?.created_at ?? now,
        now,
      ).run();
    return json({ record }, existing ? 200 : 201);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "无法写入共享案例库。";
    const status = /D1 database binding/.test(message) ? 503 : 400;
    return json({ error: message }, status);
  }
}
