import assert from "node:assert/strict";
import test from "node:test";

import { assessEventGraphProposalV34 } from "../lib/llm/validator/evidence-validator.ts";

function directTargetProposal(text: string, target: string, temperatureQuote: string) {
  return {
    contract: "sintertrace.event-graph-proposal",
    schemaVersion: "3.0.0",
    targetGranularity: "named_product",
    inventoryStatus: "complete",
    temperatureMentions: [{ id: "t1", evidenceQuote: temperatureQuote }],
    materialEntities: [{ id: "m1", canonicalName: target, evidenceQuotes: [target], relationToTarget: "target" }],
    materialRelations: [],
    events: [{
      id: "e1",
      coreEventQuote: text,
      contextQuote: text,
      triggerQuote: "sintered",
      canonicalProcessType: "sintering",
      relationToSintering: "explicit_sintering",
      assertion: "affirmed",
      temperatureLinks: [{ temperatureMentionId: "t1", basis: "explicit_local" }],
      inputMaterials: [{ materialId: "m1", evidenceQuote: target, basis: "explicit_local" }],
      outputMaterials: [],
    }],
  };
}

test("V3.4 confirms one directly evidenced target-material sintering temperature", () => {
  const text = "LiFePO4 was sintered at 700 °C.";
  const result = assessEventGraphProposalV34("LiFePO4", text, directTargetProposal(text, "LiFePO4", "700 °C"));
  assert.equal(result.validatorVersion, "3.4.0");
  assert.equal(result.status, "confirmed");
  assert.equal(result.finality.finalTemperatureC, 700);
  assert.equal(result.errors.length, 0);
});

test("V3.4 never promotes an incomplete event inventory to not_found", () => {
  const text = "The sample was annealed at 500 °C.";
  const proposal = {
    contract: "sintertrace.event-graph-proposal",
    schemaVersion: "3.0.0",
    targetGranularity: "specimen",
    inventoryStatus: "incomplete",
    temperatureMentions: [{ id: "t1", evidenceQuote: "500 °C" }],
    materialEntities: [{ id: "m1", canonicalName: "sample", evidenceQuotes: ["sample"], relationToTarget: "target" }],
    materialRelations: [],
    events: [],
  };
  const result = assessEventGraphProposalV34("sample", text, proposal);
  assert.equal(result.status, "manual_review");
  assert.notEqual(result.status, "not_found");
});

test("V3.4 refuses repeated event evidence instead of guessing an occurrence", () => {
  const sentence = "LiFePO4 was sintered at 700 °C.";
  const text = `${sentence} ${sentence}`;
  const result = assessEventGraphProposalV34("LiFePO4", text, directTargetProposal(sentence, "LiFePO4", "700 °C"));
  assert.equal(result.status, "invalid_output");
  assert.ok(result.errors.includes("CORE_EVENT_QUOTE_NOT_UNIQUE"));
  assert.ok(result.errors.includes("CONTEXT_QUOTE_NOT_UNIQUE"));
});
