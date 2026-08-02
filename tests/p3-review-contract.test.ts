import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createExtractionRecord,
  createV2Export,
  parseV2Export,
  projectLegacyV1,
  serializeV2Export,
} from "../lib/contract.ts";
import type { ExtractionRecordV2 } from "../lib/domain.ts";
import {
  isLocallySaved,
  markLocallySaved,
  parseLocalCaseStore,
  serializeLocalCaseStore,
} from "../lib/local-case-store.ts";
import { V2_EXPORT_SCHEMA } from "../lib/schema.ts";
import { allowedReviewActions, applyReviewAction, effectiveDecision } from "../lib/review.ts";
import {
  DEMO_REVIEWER,
  isSharedCase,
  prepareReopenedSharedCase,
  prepareSharedCase,
  sharedCaseMetadata,
} from "../lib/shared-case.ts";
import { goldSet, resolveGoldCase } from "./support/gold.ts";

function recordFor(id: string): ExtractionRecordV2 {
  const fixture = goldSet.cases.find((item) => item.id === id);
  assert.ok(fixture, `missing fixture ${id}`);
  const input = resolveGoldCase(fixture);
  const record = createExtractionRecord(id, input.target_material, input.text);
  assert.ok("machine" in record, `${id}: expected valid record`);
  return record;
}

test("review state is derived from the immutable machine decision", () => {
  assert.equal(recordFor("A01").review.state, "not_required");
  assert.equal(recordFor("B02").review.state, "queued");
  assert.equal(recordFor("B07").review.state, "not_required");
  assert.deepEqual(allowedReviewActions("not_required"), ["REQUEST_REVIEW"]);
  assert.deepEqual(allowedReviewActions("queued"), ["CLAIM"]);
  assert.deepEqual(allowedReviewActions("in_review"), [
    "RELEASE",
    "RESOLVE_ACCEPT_CANDIDATE",
    "RESOLVE_MANUAL_TEMPERATURE",
    "RESOLVE_NOT_FOUND",
  ]);
  assert.deepEqual(allowedReviewActions("resolved"), ["REOPEN"]);
});

test("a reviewer can accept a candidate without overwriting the machine decision", () => {
  const original = recordFor("D03");
  const machineSnapshot = structuredClone(original.machine);
  const claimed = applyReviewAction(original, {
    type: "CLAIM",
    reviewer: "human",
    at: "2026-07-31T08:00:00Z",
  });
  const resolved = applyReviewAction(claimed, {
    type: "RESOLVE_ACCEPT_CANDIDATE",
    candidateEventId: "event_1",
    reviewer: "human",
    at: "2026-07-31T08:05:00Z",
    note: "The later sintering step is the final preparation step.",
  });

  assert.deepEqual(resolved.machine, machineSnapshot);
  assert.equal(resolved.machine.decision.status, "manual_review");
  assert.deepEqual(effectiveDecision(resolved), {
    source: "human",
    status: "confirmed",
    finalTemperatureC: 1200,
    candidateEventId: "event_1",
    evidenceSpanIds: resolved.review.resolution?.evidenceSpanIds,
  });
  assert.equal(resolved.review.history.length, 2);
});

test("manual temperature requires matching parsed evidence and a note", () => {
  const original = recordFor("B02");
  const claimed = applyReviewAction(original, {
    type: "CLAIM",
    reviewer: "reviewer-1",
    at: "2026-07-31T09:00:00Z",
  });
  const temperature = original.machine.analysis.temperatureExpressions.find(
    (item) => item.normalizedValuesC[0] === 800,
  );
  assert.ok(temperature);
  const resolved = applyReviewAction(claimed, {
    type: "RESOLVE_MANUAL_TEMPERATURE",
    finalTemperatureC: 800,
    evidenceSpan: temperature.span,
    reviewer: "reviewer-1",
    at: "2026-07-31T09:10:00Z",
    note: "Domain review accepts this reported process temperature.",
  });
  assert.equal(effectiveDecision(resolved).source, "human");
  assert.equal(effectiveDecision(resolved).finalTemperatureC, 800);
  assert.equal(resolved.review.resolution?.kind, "manual_temperature");

  assert.throws(() => applyReviewAction(claimed, {
    type: "RESOLVE_MANUAL_TEMPERATURE",
    finalTemperatureC: 800,
    evidenceSpan: { ...temperature.span, quote: "rewritten evidence" },
    reviewer: "reviewer-1",
    at: "2026-07-31T09:10:00Z",
    note: "Invalid rewritten quote.",
  }), /verbatim/);

  assert.throws(() => applyReviewAction(claimed, {
    type: "RESOLVE_MANUAL_TEMPERATURE",
    finalTemperatureC: 900,
    evidenceSpan: temperature.span,
    reviewer: "reviewer-1",
    at: "2026-07-31T09:10:00Z",
    note: "This value is not present in the selected evidence.",
  }), /match an explicit value/);

  assert.throws(() => applyReviewAction(claimed, {
    type: "RESOLVE_MANUAL_TEMPERATURE",
    finalTemperatureC: 800,
    evidenceSpan: temperature.span,
    reviewer: "reviewer-1",
    at: "2026-07-31T09:10:00Z",
    note: "  ",
  }), /note is required/);
});

test("release, not-found resolution, and reopen follow the audited state machine", () => {
  const queued = recordFor("B02");
  const claimed = applyReviewAction(queued, {
    type: "CLAIM", reviewer: "human", at: "2026-07-31T10:00:00Z",
  });
  const released = applyReviewAction(claimed, {
    type: "RELEASE", reviewer: "human", at: "2026-07-31T10:01:00Z",
  });
  assert.equal(released.review.state, "queued");
  const reclaimed = applyReviewAction(released, {
    type: "CLAIM", reviewer: "reviewer-2", at: "2026-07-31T10:02:00Z",
  });
  const resolved = applyReviewAction(reclaimed, {
    type: "RESOLVE_NOT_FOUND",
    reviewer: "reviewer-2",
    at: "2026-07-31T10:03:00Z",
    note: "No final sintering event is supported.",
  });
  assert.equal(effectiveDecision(resolved).status, "not_found");
  const reopened = applyReviewAction(resolved, {
    type: "REOPEN", reviewer: "human", at: "2026-07-31T10:04:00Z", note: "New evidence arrived.",
  });
  assert.equal(reopened.review.state, "queued");
  assert.equal(reopened.review.resolution, null);
  assert.equal(reopened.review.history.length, 5);
});

test("invalid transitions, assignees, and backwards timestamps are rejected", () => {
  const queued = recordFor("B02");
  assert.throws(() => applyReviewAction(queued, {
    type: "RESOLVE_NOT_FOUND", reviewer: "human", at: "2026-07-31T11:00:00Z", note: "No result.",
  }), /not allowed/);
  const claimed = applyReviewAction(queued, {
    type: "CLAIM", reviewer: "owner", at: "2026-07-31T11:00:00Z",
  });
  assert.throws(() => applyReviewAction(claimed, {
    type: "RELEASE", reviewer: "other", at: "2026-07-31T11:01:00Z",
  }), /assignee/);
  assert.throws(() => applyReviewAction(claimed, {
    type: "RELEASE", reviewer: "owner", at: "2026-07-31T10:59:00Z",
  }), /backwards/);
});

test("V2 export/import round-trip is lossless", () => {
  const confirmed = recordFor("A01");
  const queued = recordFor("D03");
  const resolved = applyReviewAction(
    applyReviewAction(queued, {
      type: "CLAIM", reviewer: "human", at: "2026-07-31T12:00:00Z",
    }),
    {
      type: "RESOLVE_ACCEPT_CANDIDATE",
      candidateEventId: "event_1",
      reviewer: "human",
      at: "2026-07-31T12:01:00Z",
      note: "Accepted the later final stage.",
    },
  );
  const exported = createV2Export([confirmed, resolved], "2026-07-31T12:02:00Z");
  const parsed = parseV2Export(serializeV2Export(exported));
  assert.deepEqual(parsed, exported);
});

test("V2 import rejects machine tampering, unknown properties, and invalid history", () => {
  const exported = createV2Export([recordFor("A01")], "2026-07-31T13:00:00Z");
  const tamperedTemperature = structuredClone(exported);
  tamperedTemperature.records[0].machine.decision.finalTemperatureC = 999;
  assert.throws(() => parseV2Export(JSON.stringify(tamperedTemperature)), /not reproducible/);

  const unknownProperty = structuredClone(exported);
  (unknownProperty.records[0] as ExtractionRecordV2 & { unexpected?: boolean }).unexpected = true;
  assert.throws(() => parseV2Export(JSON.stringify(unknownProperty)), /unexpected/);

  const reviewed = applyReviewAction(recordFor("A01"), {
    type: "REQUEST_REVIEW", reviewer: "human", at: "2026-07-31T13:01:00Z",
  });
  const withHistory = createV2Export([reviewed], "2026-07-31T13:02:00Z");
  const invalidHistory = structuredClone(withHistory);
  invalidHistory.records[0].review.history[0].to = "resolved";
  assert.throws(() => parseV2Export(JSON.stringify(invalidHistory)), /transition/);
});

test("legacy V1 projection is explicit and maps not_found to manual_review", () => {
  const projection = projectLegacyV1(recordFor("B07"));
  assert.equal(projection.status, "manual_review");
  assert.equal(projection.temperatureC, null);
  assert.ok(projection.reasonCodes.includes("not_found_v2_projection"));
  assert.equal(projection.migration.lossy, true);
  assert.equal("confidence" in projection, false);
});

test("browser-local case store persists only explicitly saved V2 records", () => {
  const savedAt = "2026-08-02T02:00:00Z";
  const saved = markLocallySaved(recordFor("A01"), savedAt);
  const raw = serializeLocalCaseStore([recordFor("B02"), saved], savedAt);
  const restored = parseLocalCaseStore(raw);

  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, "A01");
  assert.equal(isLocallySaved(restored[0]), true);
  assert.equal(restored[0].extensions.localSavedAt, savedAt);
  assert.deepEqual(restored, [saved]);
});

test("browser-local case store rejects wrong metadata, unmarked records, and tampering", () => {
  const savedAt = "2026-08-02T02:00:00Z";
  const saved = markLocallySaved(recordFor("A01"), savedAt);

  const wrongMetadata = createV2Export([saved], savedAt);
  assert.throws(() => parseLocalCaseStore(serializeV2Export(wrongMetadata)), /metadata/);

  const unmarked = createV2Export([recordFor("A01")], savedAt);
  unmarked.extensions = { storage: "browser_local", privacy: "device_only" };
  assert.throws(() => parseLocalCaseStore(serializeV2Export(unmarked)), /unmarked/);

  const tampered = JSON.parse(serializeLocalCaseStore([saved], savedAt));
  tampered.records[0].machine.decision.finalTemperatureC = 999;
  assert.throws(() => parseLocalCaseStore(JSON.stringify(tampered)), /not reproducible/);
});

test("only a resolved human review can become an approved shared case", () => {
  const queued = recordFor("B02");
  assert.throws(
    () => prepareSharedCase(queued, "2026-08-02T03:00:00Z"),
    /已完成人工复核/,
  );

  const claimed = applyReviewAction(queued, {
    type: "CLAIM", reviewer: DEMO_REVIEWER.id, at: "2026-08-02T03:01:00Z",
  });
  const resolved = applyReviewAction(claimed, {
    type: "RESOLVE_NOT_FOUND",
    reviewer: DEMO_REVIEWER.id,
    at: "2026-08-02T03:02:00Z",
    note: "No supported final sintering event remains after evidence review.",
  });
  const shared = prepareSharedCase(resolved, "2026-08-02T03:03:00Z");

  assert.equal(isSharedCase(shared), true);
  assert.deepEqual(shared.machine, queued.machine);
  assert.equal(sharedCaseMetadata(shared)?.status, "approved");
  assert.equal(sharedCaseMetadata(shared)?.curatorId, DEMO_REVIEWER.id);
  assert.equal(shared.review.history.length, 2);
});

test("reopening a shared case appends audit history and quarantines it from approved assets", () => {
  const queued = recordFor("B02");
  const resolved = applyReviewAction(
    applyReviewAction(queued, {
      type: "CLAIM", reviewer: DEMO_REVIEWER.id, at: "2026-08-02T04:00:00Z",
    }),
    {
      type: "RESOLVE_NOT_FOUND",
      reviewer: DEMO_REVIEWER.id,
      at: "2026-08-02T04:01:00Z",
      note: "No final sintering event is supported.",
    },
  );
  const shared = prepareSharedCase(resolved, "2026-08-02T04:02:00Z");
  const reopened = applyReviewAction(shared, {
    type: "REOPEN",
    reviewer: DEMO_REVIEWER.id,
    at: "2026-08-02T04:03:00Z",
    note: "Recheck the evidence alignment.",
  });
  const quarantined = prepareReopenedSharedCase(reopened, "2026-08-02T04:03:00Z");

  assert.equal(quarantined.review.state, "queued");
  assert.equal(quarantined.review.history.at(-1)?.action, "REOPEN");
  assert.equal(sharedCaseMetadata(quarantined)?.status, "reopened");
  assert.deepEqual(quarantined.machine, queued.machine);
});

test("human evidence-range corrections round-trip without mutating the machine record", () => {
  const original = recordFor("B02");
  const machineSnapshot = structuredClone(original.machine);
  const quote = original.machine.analysis.text.slice(0, 13);
  const corrected: ExtractionRecordV2 = {
    ...original,
    extensions: {
      ...original.extensions,
      humanEvidenceAnnotations: [{
        id: "human_material_0_0_fixture",
        kind: "material",
        span: { start: 0, end: 13, quote },
        quoteSha256: "fixture-hash",
        reviewer: DEMO_REVIEWER.id,
        at: "2026-08-02T05:00:00Z",
      }],
    },
  };

  const parsed = parseV2Export(serializeV2Export(createV2Export([corrected], "2026-08-02T05:01:00Z")));
  assert.deepEqual(parsed.records[0].extensions.humanEvidenceAnnotations, corrected.extensions.humanEvidenceAnnotations);
  assert.deepEqual(parsed.records[0].machine, machineSnapshot);
});

test("the checked-in schema is Draft 2020-12 and keeps core objects closed", () => {
  const file = JSON.parse(readFileSync(
    new URL("../schemas/sintertrace-extraction-v2.schema.json", import.meta.url),
    "utf8",
  ));
  assert.equal(file.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.deepEqual(file, V2_EXPORT_SCHEMA);
  assert.equal(file.additionalProperties, false);
  assert.equal(file.$defs.extractionRecord.additionalProperties, false);
  assert.equal(file.$defs.machineRecord.additionalProperties, false);
  assert.equal(file.$defs.review.additionalProperties, false);
  assert.equal(file.$defs.evidenceSpan.additionalProperties, false);
  assert.equal(file.$defs.analysis.additionalProperties, false);
  assert.equal(file.$defs.decision.additionalProperties, false);
  assert.equal(file.$defs.manualResolution.additionalProperties, false);
});
