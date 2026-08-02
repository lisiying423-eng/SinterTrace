import assert from "node:assert/strict";
import test from "node:test";
import { extractCase, extractSinteringTemperature } from "../lib/extractor.ts";
import { sampleCases } from "../app/sampleCases.ts";

const expected = new Map<string, [number | null, string]>([
  ["p01", [700, "confirmed"]],
  ["p02", [null, "manual_review"]],
  ["p03", [700, "confirmed"]],
  ["p04", [null, "manual_review"]],
  ["p05", [null, "manual_review"]],
  ["p06", [1300, "confirmed"]],
]);

test("six supplied cases follow the evidence-first decision policy", () => {
  for (const input of sampleCases) {
    const result = extractCase(input);
    const [temperature, status] = expected.get(input.id)!;
    assert.equal(result.temperatureC, temperature, input.id);
    assert.equal(result.status, status, input.id);
  }
});

test("every non-empty result has verbatim evidence containing its temperature", () => {
  for (const input of sampleCases) {
    const result = extractCase(input);
    if (result.temperatureC !== null) {
      assert.ok(result.evidence, `${input.id} should have evidence`);
      assert.ok(input.text.includes(result.evidence!), `${input.id} evidence must be verbatim`);
      assert.match(result.evidence!, /\d+\s*°\s*C/);
    }
  }
});

test("Kelvin and Fahrenheit values are normalized to Celsius", () => {
  const kelvin = extractSinteringTemperature(
    "Testium",
    "Testium was sintered at 1073 K to obtain the final ceramic.",
  );
  const fahrenheit = extractSinteringTemperature(
    "Testium",
    "The final Testium pellet was sintered at 1832 °F.",
  );
  assert.equal(kelvin.temperatureC, 799.85);
  assert.equal(fahrenheit.temperatureC, 1000);
});

test("calcination is not silently promoted to final sintering", () => {
  const result = extractSinteringTemperature(
    "Sample-X",
    "Sample-X powder was dried at 90 °C and calcined at 800 °C for 2 h.",
  );
  assert.equal(result.temperatureC, null);
  assert.equal(result.status, "manual_review");
  assert.ok(result.reasonCodes.includes("calcination_only"));
});

test("missing input is reviewable instead of throwing", () => {
  const result = extractSinteringTemperature("", "");
  assert.equal(result.status, "manual_review");
  assert.equal(result.confidence, 0);
  assert.ok(result.reasonCodes.includes("missing_input"));
});
