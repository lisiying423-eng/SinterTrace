import { assessEventGraphProposalV3, type EventGraphAssessmentV3, type V3Decision } from "./structured-proposal.ts";

type AnyObject = Record<string, unknown>;

export interface EventGraphAssessmentV32 extends Omit<EventGraphAssessmentV3, "validatorVersion"> {
  validatorVersion: "3.2.0";
  quarantinedCandidateEventIds: string[];
}

function isObject(value: unknown): value is AnyObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function rawExplicitCandidates(proposal: unknown): AnyObject[] {
  if (!isObject(proposal) || !Array.isArray(proposal.events)) return [];
  return proposal.events.filter((event): event is AnyObject => isObject(event)
    && event.assertion === "affirmed"
    && ["explicit_sintering", "explicit_equivalence"].includes(String(event.relationToSintering)));
}

function hasSelfLoop(event: AnyObject): boolean {
  const inputIds = new Set((Array.isArray(event.inputMaterials) ? event.inputMaterials : [])
    .filter(isObject).map((link) => String(link.materialId ?? "")));
  return (Array.isArray(event.outputMaterials) ? event.outputMaterials : [])
    .filter(isObject).some((link) => inputIds.has(String(link.materialId ?? "")));
}

export function assessEventGraphProposalV32(targetMaterial: string, text: string, proposal: unknown): EventGraphAssessmentV32 {
  const base = assessEventGraphProposalV3(targetMaterial, text, proposal);
  const acceptedIds = new Set(base.graph.events.map((event) => event.id));
  const rawCandidates = rawExplicitCandidates(proposal);
  const quarantinedIds = rawCandidates
    .map((event) => String(event.id ?? ""))
    .filter((id) => id.length > 0 && !acceptedIds.has(id));
  const selfLoopIds = rawCandidates.filter(hasSelfLoop).map((event) => String(event.id ?? "")).filter(Boolean);

  let finality: V3Decision = base.finality;
  if (base.finality.status === "not_found" && quarantinedIds.length > 0) {
    finality = {
      status: "manual_review",
      basis: null,
      selectedEventId: null,
      finalTemperatureC: null,
      candidateEventIds: unique([...base.finality.candidateEventIds, ...quarantinedIds]),
      reasonCodes: unique(["QUARANTINED_POTENTIAL_SINTERING_EVENT", ...base.finality.reasonCodes]),
    };
  }

  return {
    ...base,
    validatorVersion: "3.2.0",
    status: finality.status,
    finality,
    quarantinedCandidateEventIds: unique(quarantinedIds),
    diagnostics: unique([
      ...base.diagnostics,
      ...(quarantinedIds.length > 0 ? ["V32_QUARANTINED_CANDIDATE_PRESERVED"] : []),
      ...(selfLoopIds.length > 0 ? ["SELF_LOOP_MATERIAL_FLOW_QUARANTINED"] : []),
    ]),
  };
}
