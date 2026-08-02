import type {
  EvidenceSpan,
  ExtractionExportV2,
  ExtractionRecordV2,
  LegacyV1Projection,
  P2ValidationError,
  ReviewActionKind,
  ReviewRecord,
  ReviewResolution,
  ReviewState,
} from "./domain.ts";
import { analyzeP2 } from "./decision.ts";
import { sha256Utf8 } from "./evidence.ts";
import { effectiveDecision, initialReview } from "./review.ts";

const STATE_BY_ACTION: Record<ReviewActionKind, [ReviewState, ReviewState]> = {
  REQUEST_REVIEW: ["not_required", "queued"],
  CLAIM: ["queued", "in_review"],
  RELEASE: ["in_review", "queued"],
  RESOLVE_ACCEPT_CANDIDATE: ["in_review", "resolved"],
  RESOLVE_MANUAL_TEMPERATURE: ["in_review", "resolved"],
  RESOLVE_NOT_FOUND: ["in_review", "resolved"],
  REOPEN: ["resolved", "queued"],
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!isObject(value)) throw new Error(`${label} must be an object`);
}

function assertExactKeys(value: Record<string, unknown>, keys: string[], label: string): void {
  const expected = [...keys].sort();
  const actual = Object.keys(value).sort();
  if (expected.length !== actual.length || expected.some((item, index) => item !== actual[index])) {
    throw new Error(`${label} has unexpected or missing properties`);
  }
}

function assertTimestamp(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${label} must be an ISO-8601 UTC timestamp`);
  }
}

function deepEqualJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((item, index) => deepEqualJson(item, right[index]));
  }
  if (isObject(left) && isObject(right)) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return leftKeys.length === rightKeys.length
      && leftKeys.every((key, index) => key === rightKeys[index] && deepEqualJson(left[key], right[key]));
  }
  return false;
}

function validateEvidence(span: unknown, text: string, label: string): asserts span is EvidenceSpan {
  assertObject(span, label);
  assertExactKeys(span, ["id", "kind", "sourceId", "span", "quoteSha256"], label);
  assertObject(span.span, `${label}.span`);
  assertExactKeys(span.span, ["start", "end", "quote"], `${label}.span`);
  const start = span.span.start;
  const end = span.span.end;
  const quote = span.span.quote;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start) || !Number.isInteger(end) || typeof quote !== "string") {
    throw new Error(`${label}.span has invalid fields`);
  }
  if (start < 0 || end <= start || end > text.length || quote !== text.slice(start, end)) {
    throw new Error(`${label}.span is not a verbatim input slice`);
  }
  if (span.quoteSha256 !== sha256Utf8(quote)) throw new Error(`${label}.quoteSha256 mismatch`);
}

function validateResolution(
  resolution: unknown,
  record: ExtractionRecordV2,
): asserts resolution is ReviewResolution {
  assertObject(resolution, "review.resolution");
  const base = ["kind", "status", "finalTemperatureC", "candidateEventId", "evidenceSpanIds", "reviewer", "resolvedAt", "note"];
  if (resolution.kind === "manual_temperature") base.push("manualEvidenceSpans");
  assertExactKeys(resolution, base, "review.resolution");
  if (typeof resolution.reviewer !== "string" || !resolution.reviewer.trim()) throw new Error("resolution reviewer required");
  assertTimestamp(resolution.resolvedAt, "review.resolution.resolvedAt");
  if (typeof resolution.note !== "string" || !resolution.note.trim()) throw new Error("resolution note required");
  if (!Array.isArray(resolution.evidenceSpanIds) || !resolution.evidenceSpanIds.every((item) => typeof item === "string")) {
    throw new Error("resolution evidenceSpanIds invalid");
  }

  if (resolution.kind === "accepted_candidate") {
    if (resolution.status !== "confirmed" || !Number.isFinite(resolution.finalTemperatureC) || typeof resolution.candidateEventId !== "string") {
      throw new Error("accepted candidate resolution invalid");
    }
    const event = record.machine.analysis.events.find((item) => item.id === resolution.candidateEventId);
    const temperature = event && record.machine.analysis.temperatureExpressions.find(
      (item) => item.id === event.temperatureExpressionId,
    );
    if (!temperature || temperature.shape !== "single" || temperature.normalizedValuesC[0] !== resolution.finalTemperatureC) {
      throw new Error("accepted candidate resolution does not match candidate");
    }
    const known = new Set(record.machine.evidenceSpans.map((item) => item.id));
    if (resolution.evidenceSpanIds.some((item) => !known.has(item))) throw new Error("accepted candidate evidence unknown");
  } else if (resolution.kind === "manual_temperature") {
    if (resolution.status !== "confirmed" || !Number.isFinite(resolution.finalTemperatureC) || resolution.candidateEventId !== null) {
      throw new Error("manual temperature resolution invalid");
    }
    if (!Array.isArray(resolution.manualEvidenceSpans) || resolution.manualEvidenceSpans.length === 0) {
      throw new Error("manual temperature evidence required");
    }
    resolution.manualEvidenceSpans.forEach((item, index) =>
      validateEvidence(item, record.machine.analysis.text, `manualEvidenceSpans[${index}]`)
    );
    const manualIds = new Set(resolution.manualEvidenceSpans.map((item) => item.id));
    if (resolution.evidenceSpanIds.some((item) => !manualIds.has(item))) throw new Error("manual evidence id unknown");
  } else if (resolution.kind === "not_found") {
    if (resolution.status !== "not_found" || resolution.finalTemperatureC !== null || resolution.candidateEventId !== null || resolution.evidenceSpanIds.length !== 0) {
      throw new Error("not-found resolution invalid");
    }
  } else {
    throw new Error("unknown resolution kind");
  }
}

function validateReview(record: ExtractionRecordV2): void {
  const review = record.review as ReviewRecord;
  assertObject(review, "review");
  assertExactKeys(review, ["state", "assignee", "resolution", "history"], "review");
  if (!Array.isArray(review.history)) throw new Error("review.history must be an array");
  let state: ReviewState = record.machine.decision.status === "manual_review" ? "queued" : "not_required";
  let assignee: string | null = null;
  let lastTime = -Infinity;
  for (let index = 0; index < review.history.length; index += 1) {
    const entry = review.history[index];
    assertObject(entry, `review.history[${index}]`);
    assertExactKeys(entry, ["sequence", "action", "from", "to", "at", "reviewer", "note"], `review.history[${index}]`);
    if (entry.sequence !== index || typeof entry.action !== "string" || !(entry.action in STATE_BY_ACTION)) {
      throw new Error(`review.history[${index}] sequence or action invalid`);
    }
    const [from, to] = STATE_BY_ACTION[entry.action as ReviewActionKind];
    if (entry.from !== state || entry.from !== from || entry.to !== to) throw new Error(`review.history[${index}] transition invalid`);
    assertTimestamp(entry.at, `review.history[${index}].at`);
    if (Date.parse(entry.at) < lastTime) throw new Error("review history timestamp moved backwards");
    if (typeof entry.reviewer !== "string" || !entry.reviewer.trim()) throw new Error("review history reviewer required");
    if ((entry.action === "RELEASE" || entry.action.startsWith("RESOLVE_")) && assignee !== entry.reviewer) {
      throw new Error("review history assignee mismatch");
    }
    assignee = entry.action === "CLAIM" ? entry.reviewer : to === "in_review" ? assignee : null;
    state = to;
    lastTime = Date.parse(entry.at);
  }
  if (review.state !== state || review.assignee !== assignee) throw new Error("review derived state mismatch");
  if (review.state === "resolved") validateResolution(review.resolution, record);
  else if (review.resolution !== null) throw new Error("unresolved review cannot contain a resolution");
}

function validateRecord(value: unknown): asserts value is ExtractionRecordV2 {
  assertObject(value, "record");
  assertExactKeys(value, ["id", "machine", "review", "extensions"], "record");
  if (typeof value.id !== "string" || !value.id.trim()) throw new Error("record id required");
  if (!isObject(value.extensions)) throw new Error("record extensions must be an object");
  assertObject(value.machine, "record.machine");
  const analysis = value.machine.analysis;
  assertObject(analysis, "record.machine.analysis");
  if (typeof analysis.targetMaterial !== "string" || typeof analysis.text !== "string") {
    throw new Error("machine analysis input missing");
  }
  const recomputed = analyzeP2(analysis.targetMaterial, analysis.text);
  if (!recomputed.ok || !deepEqualJson(value.machine, recomputed)) {
    throw new Error(`record ${value.id} machine analysis is not reproducible`);
  }
  validateReview(value as unknown as ExtractionRecordV2);
}

export function createExtractionRecord(
  id: string,
  targetMaterial: string,
  text: string,
): ExtractionRecordV2 | P2ValidationError {
  const machine = analyzeP2(targetMaterial, text);
  if (!machine.ok) return machine;
  const cleanId = id.trim();
  if (!cleanId) throw new Error("record id is required");
  return { id: cleanId, machine, review: initialReview(machine.decision), extensions: {} };
}

export function createV2Export(
  records: ExtractionRecordV2[],
  exportedAt: string,
): ExtractionExportV2 {
  assertTimestamp(exportedAt, "exportedAt");
  const ids = new Set<string>();
  for (const record of records) {
    validateRecord(record);
    if (ids.has(record.id)) throw new Error(`duplicate record id ${record.id}`);
    ids.add(record.id);
  }
  return {
    contract: "sintertrace.extraction",
    schemaVersion: "2.0.0",
    exportedAt,
    records: structuredClone(records),
    extensions: {},
  };
}

export function serializeV2Export(value: ExtractionExportV2): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function parseV2Export(json: string): ExtractionExportV2 {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error("invalid JSON");
  }
  assertObject(value, "export");
  assertExactKeys(value, ["contract", "schemaVersion", "exportedAt", "records", "extensions"], "export");
  if (value.contract !== "sintertrace.extraction" || value.schemaVersion !== "2.0.0") {
    throw new Error("unsupported extraction contract or schema version");
  }
  assertTimestamp(value.exportedAt, "exportedAt");
  if (!Array.isArray(value.records) || !isObject(value.extensions)) throw new Error("export records or extensions invalid");
  const ids = new Set<string>();
  for (const record of value.records) {
    validateRecord(record);
    if (ids.has(record.id)) throw new Error(`duplicate record id ${record.id}`);
    ids.add(record.id);
  }
  return value as unknown as ExtractionExportV2;
}

export function projectLegacyV1(record: ExtractionRecordV2): LegacyV1Projection {
  const effective = effectiveDecision(record);
  const manual = record.review.resolution?.kind === "manual_temperature"
    ? record.review.resolution.manualEvidenceSpans
    : [];
  const evidence = [...record.machine.evidenceSpans, ...manual]
    .find((item) => effective.evidenceSpanIds.includes(item.id));
  const notFoundProjection = effective.status === "not_found";
  const reasonCodes = record.review.state === "resolved"
    ? [`human_${record.review.resolution!.kind}`]
    : [...record.machine.decision.reasonCodes];
  if (notFoundProjection) reasonCodes.push("not_found_v2_projection");
  return {
    id: record.id,
    material: record.machine.analysis.targetMaterial,
    temperatureC: effective.finalTemperatureC,
    status: effective.status === "confirmed" ? "confirmed" : "manual_review",
    evidence: evidence?.span.quote ?? null,
    reasonCodes,
    migration: {
      sourceSchemaVersion: "2.0.0",
      lossy: true,
      notes: [
        "V2 review history, event graph, offsets and evidence hashes are omitted.",
        ...(notFoundProjection ? ["V2 not_found is projected to V1 manual_review."] : []),
      ],
    },
  };
}
