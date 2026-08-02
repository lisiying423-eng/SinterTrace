import type { ValidatedEventGraph } from "./base.ts";
import { validateEventGraphProposal } from "./base.ts";

export type V2TargetRelation = "target" | "precursor_to_target" | "derived_from_target" | "other_material" | "unclear";

export interface ValidatedEventGraphV2 extends Omit<ValidatedEventGraph, "schemaVersion" | "materials"> {
  schemaVersion: "2.0.0";
  diagnostics: string[];
  materials: Array<Omit<ValidatedEventGraph["materials"][number], "relationToTarget"> & { relationToTarget: V2TargetRelation }>;
}

export interface V2FinalityDecision {
  status: "confirmed" | "manual_review" | "no_candidate" | "invalid_output";
  basis: "terminal_material_flow" | "unique_direct_target_sintering" | null;
  selectedEventId: string | null;
  finalTemperatureC: number | null;
  candidateEventIds: string[];
  reasonCodes: string[];
}

function unique(values: string[]): string[] { return [...new Set(values)]; }

export function validateEventGraphProposalV2(targetMaterial: string, text: string, proposal: unknown): ValidatedEventGraphV2 {
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal)) {
    const legacy = validateEventGraphProposal(targetMaterial, text, proposal);
    return { ...legacy, schemaVersion: "2.0.0", diagnostics: [] } as ValidatedEventGraphV2;
  }
  const raw = proposal as Record<string, unknown>;
  const materialRelations = new Map<string, V2TargetRelation>();
  const transformedMaterials = Array.isArray(raw.materialEntities) ? raw.materialEntities.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const material = item as Record<string, unknown>;
    if (typeof material.id === "string" && typeof material.relationToTarget === "string") {
      materialRelations.set(material.id, material.relationToTarget as V2TargetRelation);
    }
    return {
      ...material,
      relationToTarget: material.relationToTarget === "precursor_to_target" ? "other_material" : material.relationToTarget,
    };
  }) : raw.materialEntities;
  const transformed = { ...raw, schemaVersion: "1.0.0", materialEntities: transformedMaterials };
  const legacy = validateEventGraphProposal(targetMaterial, text, transformed);
  const materials = legacy.materials.map((material) => ({
    ...material,
    relationToTarget: materialRelations.get(material.id) ?? material.relationToTarget,
  }));
  const diagnostics: string[] = [];
  let errors = [...legacy.errors];
  let reviewCodes = legacy.reviewCodes.filter((code) => code !== "SINTER_OUTPUT_MISSING" && code !== "TARGET_FLOW_NOT_ESTABLISHED");
  if (raw.schemaVersion !== "2.0.0") errors.push("SCHEMA_VERSION_MISMATCH");

  const materialById = new Map(materials.map((material) => [material.id, material]));
  const producers = new Map<string, ValidatedEventGraph["events"]>();
  for (const event of legacy.events) for (const output of event.outputMaterials) {
    const queue = producers.get(output.materialId) ?? [];
    queue.push(event);
    producers.set(output.materialId, queue);
  }
  const roots = (materialId: string, visiting = new Set<string>()): Set<string> => {
    if (visiting.has(materialId)) return new Set();
    const generating = producers.get(materialId) ?? [];
    if (generating.length === 0) return new Set([materialId]);
    const result = new Set<string>();
    const next = new Set(visiting).add(materialId);
    for (const event of generating) for (const input of event.inputMaterials) {
      for (const root of roots(input.materialId, next)) result.add(root);
    }
    return result;
  };

  for (const event of legacy.events.filter((candidate) => candidate.assertion === "affirmed" && ["explicit_sintering", "explicit_equivalence"].includes(candidate.relationToSintering))) {
    const inputIds = event.inputMaterials.map((link) => link.materialId);
    const outputIds = event.outputMaterials.map((link) => link.materialId);
    const ancestorIds = new Set(inputIds.flatMap((id) => [...roots(id)]));
    const targetConnected = [...inputIds, ...outputIds, ...ancestorIds]
      .some((id) => materialById.get(id)?.relationToTarget === "target");
    if (!targetConnected) reviewCodes.push("TARGET_FLOW_NOT_ESTABLISHED");
    if (outputIds.length === 0) diagnostics.push("SINTER_OUTPUT_NOT_EXPLICIT");
  }

  errors = unique(errors);
  reviewCodes = unique(reviewCodes);
  return {
    ...legacy,
    schemaVersion: "2.0.0",
    materials,
    errors,
    reviewCodes,
    diagnostics: unique(diagnostics),
    status: errors.length > 0 ? "failed" : reviewCodes.length > 0 ? "review_required" : "passed",
  };
}

export function deriveFinalityV2(graph: ValidatedEventGraphV2): V2FinalityDecision {
  if (graph.status === "failed") {
    return { status: "invalid_output", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds: [], reasonCodes: ["GRAPH_VALIDATION_FAILED", ...graph.errors] };
  }
  const materialById = new Map(graph.materials.map((material) => [material.id, material]));
  const explicit = graph.events.filter((event) => event.assertion === "affirmed" && ["explicit_sintering", "explicit_equivalence"].includes(event.relationToSintering));
  const contextual = graph.events.filter((event) => event.assertion === "affirmed" && ["contextual_candidate", "unclear"].includes(event.relationToSintering));
  const candidateEventIds = [...explicit, ...contextual].map((event) => event.id);
  if (explicit.length === 0) {
    return contextual.length > 0
      ? { status: "manual_review", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds, reasonCodes: ["PROCESS_SEMANTICS_UNRESOLVED"] }
      : { status: "no_candidate", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds: [], reasonCodes: ["NO_EXPLICIT_SINTERING_CANDIDATE"] };
  }
  if (explicit.length !== 1 || contextual.length > 0) {
    return { status: "manual_review", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds, reasonCodes: ["MULTIPLE_OR_CONFLICTING_SINTERING_CANDIDATES"] };
  }
  const event = explicit[0];
  const temperatures = event.temperatureMentionIds.map((id) => graph.temperatures.find((item) => item.id === id)).filter((item) => item !== undefined);
  if (temperatures.length !== 1 || temperatures[0].shape !== "single" || temperatures[0].normalizedValuesC.length !== 1) {
    return { status: "manual_review", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds: [event.id], reasonCodes: ["TEMPERATURE_NOT_UNIQUE_SINGLE"] };
  }
  if (graph.reviewCodes.length > 0) {
    return { status: "manual_review", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds: [event.id], reasonCodes: graph.reviewCodes };
  }

  const usedMaterialIds = new Set(graph.events.flatMap((candidate) => candidate.inputMaterials.map((link) => link.materialId)));
  const terminalOutputs = event.outputMaterials.filter((link) => !usedMaterialIds.has(link.materialId));
  const explicitFlow = [...event.inputMaterials, ...event.outputMaterials].every((link) => link.basis === "explicit_local");
  const targetInInputOrOutput = [...event.inputMaterials, ...event.outputMaterials]
    .some((link) => materialById.get(link.materialId)?.relationToTarget === "target");
  if (terminalOutputs.length > 0 && explicitFlow && targetInInputOrOutput) {
    return {
      status: "confirmed",
      basis: "terminal_material_flow",
      selectedEventId: event.id,
      finalTemperatureC: temperatures[0].normalizedValuesC[0],
      candidateEventIds: [event.id],
      reasonCodes: ["UNIQUE_EXPLICIT_SINTERING", "EXPLICIT_TERMINAL_MATERIAL_FLOW", "TARGET_FLOW_CONNECTED"],
    };
  }

  const directTargetInputs = event.inputMaterials.filter((link) => link.basis === "explicit_local" && materialById.get(link.materialId)?.relationToTarget === "target");
  if (directTargetInputs.length > 0) {
    return {
      status: "confirmed",
      basis: "unique_direct_target_sintering",
      selectedEventId: event.id,
      finalTemperatureC: temperatures[0].normalizedValuesC[0],
      candidateEventIds: [event.id],
      reasonCodes: ["UNIQUE_EXPLICIT_SINTERING", "DIRECT_TARGET_MATERIAL_EVIDENCE", "IMPLICIT_STATE_TRANSITION"],
    };
  }
  return {
    status: "manual_review",
    basis: null,
    selectedEventId: null,
    finalTemperatureC: null,
    candidateEventIds: [event.id],
    reasonCodes: ["FINALITY_NOT_DETERMINISTIC", ...(graph.diagnostics.includes("SINTER_OUTPUT_NOT_EXPLICIT") ? ["SINTER_OUTPUT_NOT_EXPLICIT"] : [])],
  };
}
