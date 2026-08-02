import assert from "node:assert/strict";
import test from "node:test";
import { analyzeP2 } from "../lib/decision.ts";
import { sha256Utf8 } from "../lib/evidence.ts";
import { goldSet, resolveGoldCase } from "./support/gold.ts";

test("P2 matches all 48 gold decisions, temperatures, and required reasons", () => {
  for (const fixture of goldSet.cases) {
    const input = resolveGoldCase(fixture);
    const response = analyzeP2(input.target_material, input.text);

    if (fixture.expected.response === "validation_error") {
      assert.equal(response.ok, false, `${fixture.id}: expected validation error`);
      if (!response.ok) {
        for (const reason of fixture.expected.required_reason_codes ?? []) {
          assert.ok(response.reasonCodes.includes(reason as never), `${fixture.id}: missing ${reason}`);
        }
      }
      continue;
    }

    assert.equal(response.ok, true, `${fixture.id}: expected record`);
    if (!response.ok) continue;
    assert.equal(response.decision.status, fixture.expected.status, `${fixture.id}: wrong status`);
    assert.equal(
      response.decision.finalTemperatureC,
      fixture.expected.temperature_c ?? null,
      `${fixture.id}: wrong final temperature`,
    );
    for (const reason of fixture.expected.required_reason_codes ?? []) {
      assert.ok(response.decision.reasonCodes.includes(reason as never), `${fixture.id}: missing ${reason}`);
    }
    for (const reason of fixture.expected.forbidden_reason_codes ?? []) {
      assert.ok(!response.decision.reasonCodes.includes(reason as never), `${fixture.id}: forbidden ${reason}`);
    }
    const quotes = response.evidenceSpans.map((item) => item.span.quote).join("\n");
    for (const fragment of fixture.expected.evidence_must_contain ?? []) {
      assert.ok(quotes.includes(fragment), `${fixture.id}: evidence missing ${fragment}`);
    }
  }
});

test("every confirmed result satisfies the auto-confirm invariants", () => {
  for (const fixture of goldSet.cases) {
    const input = resolveGoldCase(fixture);
    const response = analyzeP2(input.target_material, input.text);
    if (!response.ok || response.decision.status !== "confirmed") continue;

    assert.notEqual(response.decision.finalTemperatureC, null, `${fixture.id}: missing value`);
    assert.ok(response.decision.selectedCandidateEventId, `${fixture.id}: missing selected event`);
    const event = response.analysis.events.find(
      (item) => item.id === response.decision.selectedCandidateEventId,
    );
    assert.ok(event, `${fixture.id}: selected event absent`);
    assert.equal(event.process, "sintering", `${fixture.id}: wrong process`);
    assert.equal(event.assertion, "affirmed", `${fixture.id}: wrong assertion`);
    const temperature = response.analysis.temperatureExpressions.find(
      (item) => item.id === event.temperatureExpressionId,
    );
    assert.equal(temperature?.shape, "single", `${fixture.id}: non-single confirmed`);
    assert.equal(temperature?.normalizedValuesC.length, 1, `${fixture.id}: non-unique value`);
    assert.ok(response.decision.primaryEvidenceSpanIds.length >= 3, `${fixture.id}: weak evidence set`);
  }
});

test("P2 has zero false automatic confirmations on the gold set", () => {
  const falseConfirmations: string[] = [];
  for (const fixture of goldSet.cases) {
    const input = resolveGoldCase(fixture);
    const response = analyzeP2(input.target_material, input.text);
    if (response.ok && response.decision.status === "confirmed" && fixture.expected.status !== "confirmed") {
      falseConfirmations.push(fixture.id);
    }
  }
  assert.deepEqual(falseConfirmations, []);
});

test("evidence offsets and hashes are exact and results are deterministic", () => {
  assert.equal(sha256Utf8("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  for (const fixture of goldSet.cases) {
    const input = resolveGoldCase(fixture);
    const first = analyzeP2(input.target_material, input.text);
    const second = analyzeP2(input.target_material, input.text);
    assert.deepEqual(first, second, `${fixture.id}: nondeterministic output`);
    if (!first.ok) continue;
    assert.equal(first.sourceSha256, sha256Utf8(input.text));
    for (const evidence of first.evidenceSpans) {
      assert.equal(evidence.span.quote, input.text.slice(evidence.span.start, evidence.span.end));
      assert.equal(evidence.quoteSha256, sha256Utf8(evidence.span.quote));
    }
    const knownIds = new Set(first.evidenceSpans.map((item) => item.id));
    for (const id of first.decision.primaryEvidenceSpanIds) assert.ok(knownIds.has(id));
  }
});
