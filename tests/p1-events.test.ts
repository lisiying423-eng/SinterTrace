import assert from "node:assert/strict";
import test from "node:test";
import { analyzeP1 } from "../lib/events.ts";
import type { P1Analysis, TemperatureShape } from "../lib/domain.ts";
import { goldSet, resolveGoldCase } from "./support/gold.ts";

function analyzeGold(id: string): P1Analysis {
  const fixture = goldSet.cases.find((item) => item.id === id);
  assert.ok(fixture, `missing gold fixture ${id}`);
  const input = resolveGoldCase(fixture);
  return analyzeP1(input.target_material, input.text);
}

function expressionOfShape(analysis: P1Analysis, shape: TemperatureShape) {
  const expression = analysis.temperatureExpressions.find((item) => item.shape === shape);
  assert.ok(expression, `expected ${shape} expression`);
  return expression;
}

function eventValues(analysis: P1Analysis) {
  const temperatures = new Map(
    analysis.temperatureExpressions.map((item) => [item.id, item.rawValues]),
  );
  return analysis.events.map((event) => ({
    process: event.process,
    values: temperatures.get(event.temperatureExpressionId),
    assertion: event.assertion,
    stage: event.stage,
    targetLink: event.targetLink.kind,
  }));
}

test("P1 parses single Celsius, Kelvin, Fahrenheit, and decimal values", () => {
  const celsius = expressionOfShape(analyzeGold("A01"), "single");
  const kelvin = expressionOfShape(analyzeGold("A02"), "single");
  const fahrenheit = expressionOfShape(analyzeGold("A03"), "single");
  const decimal = expressionOfShape(analyzeGold("A04"), "single");

  assert.deepEqual(celsius.normalizedValuesC, [1500]);
  assert.deepEqual(kelvin.normalizedValuesC, [799.85]);
  assert.deepEqual(fahrenheit.normalizedValuesC, [1000]);
  assert.deepEqual(decimal.normalizedValuesC, [1125.5]);
});
test("P1 preserves series, range, uncertainty, and rate semantics", () => {
  const series = expressionOfShape(analyzeGold("E01"), "series");
  const range = expressionOfShape(analyzeGold("E02"), "range");
  const uncertainty = expressionOfShape(analyzeGold("E06"), "uncertainty");
  const rate = expressionOfShape(analyzeGold("F01"), "rate");

  assert.deepEqual(series.rawValues, [900, 1000, 1100]);
  assert.deepEqual(range.rawValues, [900, 1100]);
  assert.deepEqual(uncertainty.rawValues, [1100]);
  assert.equal(uncertainty.uncertaintyRaw, 10);
  assert.deepEqual(uncertainty.normalizedValuesC, [1100]);
  assert.equal(rate.ratePer, "min");
  assert.equal(rate.normalizedRateCPerTime, 5);
  assert.deepEqual(rate.normalizedValuesC, []);
});

test("P1 keeps repeated-unit official lists as one series", () => {
  assert.deepEqual(expressionOfShape(analyzeGold("O04"), "series").rawValues, [800, 1000, 1250]);
  assert.deepEqual(expressionOfShape(analyzeGold("O05"), "series").rawValues, [1200, 1300]);
});

test("P1 binds drying, calcination, and sintering temperatures to separate events", () => {
  const values = eventValues(analyzeGold("B01"));
  assert.deepEqual(values.map((item) => [item.process, item.values]), [
    ["drying", [120]],
    ["calcination", [800]],
    ["sintering", [1100]],
  ]);
  assert.equal(values[2].stage, "final");
});

test("P1 separates later annealing, measurement, and heating-rate events", () => {
  assert.deepEqual(eventValues(analyzeGold("B03")).map((item) => [item.process, item.values]), [
    ["sintering", [1100]],
    ["annealing", [700]],
  ]);
  assert.deepEqual(eventValues(analyzeGold("B04")).map((item) => [item.process, item.values]), [
    ["sintering", [1200]],
    ["measurement", [600]],
  ]);
  assert.deepEqual(eventValues(analyzeGold("B05")).map((item) => [item.process, item.values]), [
    ["heat_treatment", [5]],
    ["sintering", [1100]],
  ]);
});

test("P1 distinguishes pre-sintering from final sintering", () => {
  const values = eventValues(analyzeGold("D01"));
  assert.deepEqual(values.map((item) => [item.process, item.values, item.stage]), [
    ["pre_sintering", [800], "intermediate"],
    ["sintering", [1200], "final"],
  ]);
});

test("P1 records negated, hypothetical, and cited assertions", () => {
  const negated = eventValues(analyzeGold("B07"));
  const hypothetical = eventValues(analyzeGold("D06"));
  const cited = eventValues(analyzeGold("D07"));

  assert.equal(negated.find((item) => item.process === "sintering")?.assertion, "negated");
  assert.equal(hypothetical[0].assertion, "hypothetical");
  assert.equal(cited[0].assertion, "cited");
});

test("P1 uses clause-local target links before sentence context", () => {
  const values = eventValues(analyzeGold("C06"));
  assert.deepEqual(values.map((item) => [item.values, item.targetLink]), [
    [[900], "same_clause"],
    [[1400], "same_sentence"],
  ]);
});

test("all P1 spans are verbatim slices of the original input", () => {
  for (const fixture of goldSet.cases) {
    const input = resolveGoldCase(fixture);
    if (!input.text) continue;
    const analysis = analyzeP1(input.target_material, input.text);
    const spans = [
      ...analysis.sentences,
      ...analysis.clauses,
      ...analysis.temperatureExpressions.map((item) => item.span),
      ...analysis.processMentions.map((item) => item.span),
      ...analysis.stageMentions.map((item) => item.span),
      ...analysis.materialMentions.map((item) => item.span),
      ...analysis.events.map((item) => item.sourceSpan),
    ];
    for (const span of spans) {
      assert.equal(
        span.quote,
        input.text.slice(span.start, span.end),
        `${fixture.id}: invalid span [${span.start}, ${span.end})`,
      );
    }
  }
});
