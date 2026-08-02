import { deriveFinalityV2, validateEventGraphProposalV2, type V2FinalityDecision, type ValidatedEventGraphV2 } from "./material-flow.ts";

export interface EventAssessmentV21 {
  eventIndex: number;
  eventId: string;
  status: "valid" | "review" | "quarantined";
  potentialSinteringConflict: boolean;
  errors: string[];
  reviewCodes: string[];
}

export interface EventGraphAssessmentV21 {
  contract: "sintertrace.event-graph-assessment";
  validatorVersion: "2.1.1";
  status: "confirmed" | "manual_review" | "no_candidate" | "invalid_output";
  graph: ValidatedEventGraphV2;
  finality: V2FinalityDecision;
  events: EventAssessmentV21[];
  diagnostics: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function unique(values: string[]): string[] { return [...new Set(values)]; }

function potentialSinteringConflict(event: unknown): boolean {
  if (!isObject(event)) return true;
  const relation = typeof event.relationToSintering === "string" ? event.relationToSintering : "";
  const process = typeof event.canonicalProcessType === "string" ? event.canonicalProcessType : "";
  const evidence = `${String(event.triggerQuote ?? "")} ${String(event.eventQuote ?? "")}`;
  return relation !== "not_sintering"
    || ["sintering", "pre_sintering", "firing", "unclear"].includes(process)
    || /sinter|spark\s+plasma|\bSPS\b|\bfir(?:e|ed|ing)\b|densif(?:y|ied|ication)/i.test(evidence);
}

function normalizeVerbatimAliases(text: string, proposal: unknown): { proposal: Record<string, unknown>; downgradedEventIds: string[] } | null {
  if (!isObject(proposal)) return null;
  const copy = structuredClone(proposal);
  copy.schemaVersion = "2.0.0";
  if (!Array.isArray(copy.materialEntities) || !Array.isArray(copy.events)) return { proposal: copy, downgradedEventIds: [] };
  const materials = new Map<string, Record<string, unknown>>();
  for (const item of copy.materialEntities) if (isObject(item) && typeof item.id === "string") materials.set(item.id, item);
  const downgradedEventIds: string[] = [];
  for (const event of copy.events) {
    if (!isObject(event)) continue;
    for (const field of ["inputMaterials", "outputMaterials"] as const) {
      if (!Array.isArray(event[field])) continue;
      for (const link of event[field]) {
        if (!isObject(link) || typeof link.materialId !== "string" || typeof link.evidenceQuote !== "string") continue;
        const material = materials.get(link.materialId);
        if (!material || !Array.isArray(material.evidenceQuotes) || material.evidenceQuotes.includes(link.evidenceQuote)) continue;
        if (!text.includes(link.evidenceQuote)) continue;
        material.evidenceQuotes.push(link.evidenceQuote);
        link.basis = "unclear";
        if (typeof event.id === "string") downgradedEventIds.push(event.id);
      }
    }
  }
  return { proposal: copy, downgradedEventIds: unique(downgradedEventIds) };
}

function manualForQuarantinedCandidates(decision: V2FinalityDecision, ids: string[]): V2FinalityDecision {
  return {
    status: "manual_review",
    basis: null,
    selectedEventId: null,
    finalTemperatureC: null,
    candidateEventIds: unique([...decision.candidateEventIds, ...ids]),
    reasonCodes: unique(["QUARANTINED_POTENTIAL_SINTERING_EVENT", ...decision.reasonCodes]),
  };
}

export function assessEventGraphProposalV21(targetMaterial: string, text: string, proposal: unknown): EventGraphAssessmentV21 {
  const normalized = normalizeVerbatimAliases(text, proposal);
  const rootProposal = normalized?.proposal ?? proposal;
  const root = isObject(rootProposal) ? rootProposal : {};
  const rawEvents = Array.isArray(root.events) ? root.events : [];
  const rootOnly = isObject(rootProposal) ? { ...rootProposal, events: [] } : rootProposal;
  const rootGraph = validateEventGraphProposalV2(targetMaterial, text, rootOnly);
  const rootErrors = [...rootGraph.errors];
  if (!Array.isArray(root.events)) rootErrors.push("EVENTS_NOT_ARRAY");

  const idCounts = new Map<string, number>();
  for (const event of rawEvents) if (isObject(event) && typeof event.id === "string") idCounts.set(event.id, (idCounts.get(event.id) ?? 0) + 1);
  const events: EventAssessmentV21[] = rawEvents.map((event, index) => {
    const eventId = isObject(event) && typeof event.id === "string" ? event.id : `invalid-event-${index + 1}`;
    const graph = validateEventGraphProposalV2(targetMaterial, text, { ...root, events: [event] });
    const errors = unique([
      ...graph.errors.filter((code) => !rootErrors.includes(code)),
      ...((idCounts.get(eventId) ?? 0) > 1 ? ["DUPLICATE_EVENT_ID"] : []),
    ]);
    const reviewCodes = unique([
      ...graph.reviewCodes,
      ...(normalized?.downgradedEventIds.includes(eventId) ? ["LINK_ALIAS_DOWNGRADED_TO_UNCLEAR"] : []),
    ]);
    return {
      eventIndex: index,
      eventId,
      status: errors.length > 0 ? "quarantined" : reviewCodes.length > 0 ? "review" : "valid",
      potentialSinteringConflict: potentialSinteringConflict(event),
      errors,
      reviewCodes,
    };
  });

  const acceptedIndexes = new Set(events.filter((event) => event.status !== "quarantined").map((event) => event.eventIndex));
  const sanitized = isObject(rootProposal)
    ? { ...rootProposal, events: rawEvents.filter((_event, index) => acceptedIndexes.has(index)) }
    : rootProposal;
  const graph = validateEventGraphProposalV2(targetMaterial, text, sanitized);
  let finality = deriveFinalityV2(graph);
  const quarantinedCandidates = events.filter((event) => event.status === "quarantined" && event.potentialSinteringConflict).map((event) => event.eventId);
  if (rootErrors.length > 0) {
    finality = {
      status: "invalid_output",
      basis: null,
      selectedEventId: null,
      finalTemperatureC: null,
      candidateEventIds: [],
      reasonCodes: unique(["ROOT_OR_ENTITY_VALIDATION_FAILED", ...rootErrors]),
    };
  } else if (quarantinedCandidates.length > 0) {
    finality = manualForQuarantinedCandidates(finality, quarantinedCandidates);
  }
  const nonCandidateQuarantine = events.some((event) => event.status === "quarantined" && !event.potentialSinteringConflict);
  const diagnostics = unique([
    ...(normalized?.downgradedEventIds.length ? ["VERBATIM_LINK_ALIASES_DOWNGRADED"] : []),
    ...(nonCandidateQuarantine ? ["NON_CANDIDATE_EVENTS_QUARANTINED"] : []),
  ]);
  return {
    contract: "sintertrace.event-graph-assessment",
    validatorVersion: "2.1.1",
    status: finality.status,
    graph,
    finality,
    events,
    diagnostics,
  };
}
