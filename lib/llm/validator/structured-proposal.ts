import { deriveFinalityV2, type V2FinalityDecision, type ValidatedEventGraphV2 } from "./material-flow.ts";
import { assessEventGraphProposalV21 } from "./candidate-isolation.ts";

type AnyObject = Record<string, unknown>;
type Span = { start: number; end: number; quote: string };

export interface V3TemperatureLinkAssessment {
  eventId: string;
  temperatureMentionId: string;
  status: "accepted" | "rejected";
  reasonCodes: string[];
}

export interface V3Decision extends Omit<V2FinalityDecision, "status"> {
  status: "confirmed" | "manual_review" | "not_found" | "invalid_output";
}

export interface EventGraphAssessmentV3 {
  contract: "sintertrace.event-graph-assessment";
  validatorVersion: "3.0.0";
  status: V3Decision["status"];
  graph: ValidatedEventGraphV2;
  finality: V3Decision;
  temperatureLinks: V3TemperatureLinkAssessment[];
  trustedMaterialRelations: string[];
  diagnostics: string[];
  errors: string[];
}

const FORM_WORDS = new Set(["powder", "powders", "pellet", "pellets", "disk", "disks", "disc", "discs", "substrate", "sample", "samples", "ceramic", "bulk", "electrolyte", "dense", "fine", "porous", "polycrystalline", "bar", "bars"]);
const PROCESS_CUES = /spark\s+plasma\s+sintering|\bsinter(?:ed|ing)?\b|\banneal(?:ed|ing)?\b|\bcalcin(?:ed|ing|ation)?\b|\bfir(?:ed|ing)\b|\bheat(?:ed|ing)?\b|\bdry(?:ied|ing)?\b|\bmeasur(?:ed|ing|ement)?\b|\bcool(?:ed|ing)?\b|\bquench(?:ed|ing)?\b/gi;

function isObject(value: unknown): value is AnyObject { return !!value && typeof value === "object" && !Array.isArray(value); }
function unique(values: string[]): string[] { return [...new Set(values)]; }
function normalize(value: string): string { return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""); }
function occurrences(text: string, quote: string, base = 0): Span[] {
  const found: Span[] = [];
  if (!quote) return found;
  let cursor = 0;
  while (cursor <= text.length - quote.length) {
    const start = text.indexOf(quote, cursor);
    if (start < 0) break;
    found.push({ start: base + start, end: base + start + quote.length, quote });
    cursor = start + 1;
  }
  return found;
}
function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function nextMaterialId(materials: AnyObject[]): string {
  const highest = materials.reduce((max, item) => Math.max(max, Number(String(item.id ?? "").slice(1)) || 0), 0);
  return `m${highest + 1}`;
}
function enclosingContext(text: string, core: string): string {
  const located = occurrences(text, core);
  if (located.length !== 1) return core;
  const span = located[0];
  const before = text.slice(0, span.start);
  const boundary = Math.max(before.lastIndexOf(". "), before.lastIndexOf(".\n"), before.lastIndexOf("\n"));
  let start = boundary < 0 ? 0 : boundary + (before.slice(boundary, boundary + 2) === ". " ? 2 : 1);
  while (/\s/.test(text[start] ?? "")) start += 1;
  const after = text.slice(span.end);
  const match = after.match(/[.!?](?=\s|$)/);
  const end = match?.index === undefined ? span.end : span.end + match.index + 1;
  return text.slice(start, end);
}
function targetGranularity(target: string): "composition" | "specimen" | "named_product" | "unknown" {
  if (/(?:[A-Z][a-z]?\d*){2,}|[A-Z][a-z]?\d+[A-Z]/.test(target) && /\d/.test(target)) return "composition";
  if (/\b(?:pellet|disk|disc|substrate|bar|specimen)\b/i.test(target)) return "specimen";
  return target.trim() ? "named_product" : "unknown";
}
function processFamily(value: string): string {
  if (/spark\s+plasma|sinter/i.test(value)) return "sintering";
  if (/anneal/i.test(value)) return "annealing";
  if (/calcin/i.test(value)) return "calcination";
  if (/\bfir/i.test(value)) return "firing";
  if (/\bheat/i.test(value)) return "heat_treatment";
  if (/\bdry/i.test(value)) return "drying";
  if (/measur/i.test(value)) return "measurement";
  if (/cool|quench/i.test(value)) return "cooling";
  return value;
}

export function migrateV2ProposalToV3(targetMaterial: string, text: string, proposal: unknown) {
  const raw = isObject(proposal) ? structuredClone(proposal) : {};
  const temperatureMentions = Array.isArray(raw.temperatureMentions) ? raw.temperatureMentions.filter(isObject) : [];
  const materialEntities = Array.isArray(raw.materialEntities) ? raw.materialEntities.filter(isObject).map((item) => ({ ...item, evidenceQuotes: Array.isArray(item.evidenceQuotes) ? [...item.evidenceQuotes] : [] })) : [];
  const rawEvents = Array.isArray(raw.events) ? raw.events.filter(isObject) : [];
  const outputIds = new Set(rawEvents.flatMap((event) => Array.isArray(event.outputMaterials) ? event.outputMaterials.filter(isObject).map((link) => String(link.materialId ?? "")) : []));
  const normalizedTarget = normalize(targetMaterial);

  for (const material of materialEntities) {
    const candidates = [String(material.canonicalName ?? ""), ...(material.evidenceQuotes as unknown[]).map(String)].map(normalize);
    if (material.relationToTarget === "target" && !candidates.some((candidate) => candidate.includes(normalizedTarget) || normalizedTarget.includes(candidate))) {
      material.relationToTarget = outputIds.has(String(material.id)) ? "derived_from_target" : "unclear";
    }
  }
  for (const event of rawEvents) for (const field of ["inputMaterials", "outputMaterials"]) {
    for (const link of Array.isArray(event[field]) ? event[field].filter(isObject) : []) {
      const material = materialEntities.find((candidate) => candidate.id === link.materialId);
      if (material && typeof link.evidenceQuote === "string" && text.includes(link.evidenceQuote) && !(material.evidenceQuotes as unknown[]).includes(link.evidenceQuote)) {
        (material.evidenceQuotes as unknown[]).push(link.evidenceQuote);
      }
    }
  }

  let exactTarget = materialEntities.find((material) => [String(material.canonicalName ?? ""), ...(material.evidenceQuotes as unknown[]).map(String)]
    .some((candidate) => normalize(candidate) === normalizedTarget));
  if (!exactTarget && text.includes(targetMaterial)) {
    exactTarget = { id: nextMaterialId(materialEntities), canonicalName: targetMaterial, evidenceQuotes: [targetMaterial], relationToTarget: "target" };
    materialEntities.push(exactTarget);
  }
  const materialRelations: AnyObject[] = [];
  if (exactTarget) {
    const aliasMatch = text.match(new RegExp(`${escapeRegex(targetMaterial)}\\s*\\(([^)]+)\\)`));
    const alias = aliasMatch?.[1]?.trim();
    if (alias && /^[A-Za-z][A-Za-z0-9+_-]{1,20}$/.test(alias)) {
      let aliasEntity = materialEntities.find((material) => (material.evidenceQuotes as unknown[]).includes(alias));
      if (!aliasEntity) {
        aliasEntity = { id: nextMaterialId(materialEntities), canonicalName: alias, evidenceQuotes: [alias], relationToTarget: "unclear" };
        materialEntities.push(aliasEntity);
      }
      materialRelations.push({
        id: `r${materialRelations.length + 1}`,
        leftMaterialId: exactTarget.id,
        rightMaterialId: aliasEntity.id,
        type: "explicit_parenthetical_alias",
        basis: "document_explicit",
        evidenceQuote: aliasMatch?.[0],
        leftQuote: targetMaterial,
        rightQuote: alias,
      });
      for (const material of materialEntities) {
        if (material.id === exactTarget.id || material.id === aliasEntity.id) continue;
        const quote = (material.evidenceQuotes as unknown[]).map(String).find((candidate) => {
          const words = candidate.trim().split(/\s+/);
          return normalize(words[0] ?? "") === normalize(alias) && words.slice(1).every((word) => FORM_WORDS.has(word.toLowerCase().replace(/[^a-z]/g, "")));
        });
        if (!quote) continue;
        materialRelations.push({
          id: `r${materialRelations.length + 1}`,
          leftMaterialId: aliasEntity.id,
          rightMaterialId: material.id,
          type: "same_composition_form",
          basis: "deterministic_form",
          evidenceQuote: quote,
          leftQuote: alias,
          rightQuote: quote,
        });
      }
    }
  }

  const temperaturesById = new Map(temperatureMentions.map((item) => [String(item.id), String(item.evidenceQuote ?? "")]));
  const events = rawEvents.map((event) => {
    const coreEventQuote = String(event.eventQuote ?? "");
    const contextQuote = enclosingContext(text, coreEventQuote);
    const temperatureLinks = (Array.isArray(event.temperatureMentionIds) ? event.temperatureMentionIds : []).map((id) => {
      const evidence = temperaturesById.get(String(id)) ?? "";
      return {
        temperatureMentionId: String(id),
        basis: occurrences(coreEventQuote, evidence).length === 1 ? "explicit_local" : occurrences(contextQuote, evidence).length === 1 ? "cross_sentence" : "model_inferred",
      };
    });
    return {
      id: event.id,
      coreEventQuote,
      contextQuote,
      triggerQuote: event.triggerQuote,
      canonicalProcessType: event.canonicalProcessType,
      relationToSintering: event.relationToSintering,
      assertion: event.assertion,
      temperatureLinks,
      inputMaterials: Array.isArray(event.inputMaterials) ? event.inputMaterials : [],
      outputMaterials: Array.isArray(event.outputMaterials) ? event.outputMaterials : [],
    };
  });
  return {
    contract: "sintertrace.event-graph-proposal",
    schemaVersion: "3.0.0",
    targetGranularity: targetGranularity(targetMaterial),
    inventoryStatus: "complete",
    temperatureMentions,
    materialEntities,
    materialRelations,
    events,
  };
}

function relationTrusted(text: string, relation: AnyObject, materials: Map<string, AnyObject>): boolean {
  const evidence = String(relation.evidenceQuote ?? "");
  const left = String(relation.leftQuote ?? "");
  const right = String(relation.rightQuote ?? "");
  if (!materials.has(String(relation.leftMaterialId)) || !materials.has(String(relation.rightMaterialId))) return false;
  if (occurrences(text, evidence).length === 0 || !evidence.includes(left) || !evidence.includes(right)) return false;
  if (relation.type === "explicit_parenthetical_alias" && relation.basis === "document_explicit") {
    return new RegExp(`${escapeRegex(left)}\\s*\\(\\s*${escapeRegex(right)}\\s*\\)`).test(evidence);
  }
  if (relation.type === "same_composition_form" && relation.basis === "deterministic_form") {
    const words = right.trim().split(/\s+/);
    return normalize(words[0] ?? "") === normalize(left) && words.slice(1).length > 0
      && words.slice(1).every((word) => FORM_WORDS.has(word.toLowerCase().replace(/[^a-z]/g, "")));
  }
  return false;
}

function temperatureLinkStatus(event: AnyObject, context: string, temperatureId: string, evidence: string): V3TemperatureLinkAssessment {
  const eventId = String(event.id ?? "");
  const located = occurrences(context, evidence);
  if (located.length !== 1) return { eventId, temperatureMentionId: temperatureId, status: "rejected", reasonCodes: ["TEMPERATURE_NOT_UNIQUE_IN_CONTEXT"] };
  const temperatureStart = located[0].start;
  const cues = [...context.matchAll(PROCESS_CUES)].filter((match) => (match.index ?? 0) < temperatureStart);
  const nearest = cues.at(-1)?.[0] ?? "";
  const expected = processFamily(String(event.canonicalProcessType ?? event.triggerQuote ?? ""));
  if (nearest && processFamily(nearest) !== expected) {
    return { eventId, temperatureMentionId: temperatureId, status: "rejected", reasonCodes: ["TEMPERATURE_BOUND_TO_OTHER_PROCESS"] };
  }
  return { eventId, temperatureMentionId: temperatureId, status: "accepted", reasonCodes: [] };
}

export function assessEventGraphProposalV3(targetMaterial: string, text: string, proposal: unknown): EventGraphAssessmentV3 {
  const errors: string[] = [];
  const diagnostics: string[] = [];
  if (!isObject(proposal)) errors.push("ROOT_NOT_OBJECT");
  const root = isObject(proposal) ? proposal : {};
  if (root.contract !== "sintertrace.event-graph-proposal" || root.schemaVersion !== "3.0.0") errors.push("V3_CONTRACT_MISMATCH");
  if (!['composition', 'specimen', 'named_product', 'unknown'].includes(String(root.targetGranularity))) errors.push("INVALID_TARGET_GRANULARITY");
  if (!['complete', 'incomplete'].includes(String(root.inventoryStatus))) errors.push("INVALID_INVENTORY_STATUS");
  const materialsArray = Array.isArray(root.materialEntities) ? root.materialEntities.filter(isObject) : [];
  const materials = new Map(materialsArray.map((item) => [String(item.id), item]));
  const relations = Array.isArray(root.materialRelations) ? root.materialRelations.filter(isObject) : [];
  const trustedRelations = relations.filter((relation) => relationTrusted(text, relation, materials));
  if (trustedRelations.length !== relations.filter((relation) => ["document_explicit", "deterministic_form"].includes(String(relation.basis))).length) {
    errors.push("INVALID_TRUSTED_MATERIAL_RELATION");
  }
  if (relations.some((relation) => ["model_inferred", "knowledge_base"].includes(String(relation.basis)))) diagnostics.push("UNTRUSTED_MATERIAL_RELATIONS_REVIEW_ONLY");

  const normalizedTarget = normalize(targetMaterial);
  const exactTargetIds = new Set(materialsArray.filter((material) => [String(material.canonicalName ?? ""), ...(Array.isArray(material.evidenceQuotes) ? material.evidenceQuotes.map(String) : [])]
    .some((candidate) => normalize(candidate) === normalizedTarget)).map((material) => String(material.id)));
  if (exactTargetIds.size === 0) diagnostics.push("TARGET_IDENTITY_UNSUPPORTED");
  const adjacency = new Map<string, Set<string>>();
  for (const relation of trustedRelations) {
    const left = String(relation.leftMaterialId); const right = String(relation.rightMaterialId);
    if (!adjacency.has(left)) adjacency.set(left, new Set());
    if (!adjacency.has(right)) adjacency.set(right, new Set());
    adjacency.get(left)?.add(right); adjacency.get(right)?.add(left);
  }
  const targetConnected = new Set(exactTargetIds);
  const queue = [...exactTargetIds];
  while (queue.length) {
    const current = queue.shift()!;
    for (const next of adjacency.get(current) ?? []) if (!targetConnected.has(next)) { targetConnected.add(next); queue.push(next); }
  }

  const rawTemperatures = Array.isArray(root.temperatureMentions) ? root.temperatureMentions.filter(isObject) : [];
  const temperatureById = new Map(rawTemperatures.map((item) => [String(item.id), String(item.evidenceQuote ?? "")]));
  const linkAssessments: V3TemperatureLinkAssessment[] = [];
  const rawEvents = Array.isArray(root.events) ? root.events.filter(isObject) : [];
  const transformedEvents = rawEvents.map((event) => {
    const core = String(event.coreEventQuote ?? "");
    const context = String(event.contextQuote ?? "");
    if (occurrences(text, core).length !== 1) errors.push("CORE_EVENT_QUOTE_NOT_UNIQUE");
    if (occurrences(text, context).length !== 1) errors.push("CONTEXT_QUOTE_NOT_UNIQUE");
    if (!context.includes(core)) errors.push("CORE_EVENT_NOT_IN_CONTEXT");
    const acceptedIds: string[] = [];
    for (const link of Array.isArray(event.temperatureLinks) ? event.temperatureLinks.filter(isObject) : []) {
      const id = String(link.temperatureMentionId ?? "");
      const evidence = temperatureById.get(id);
      const assessed = evidence ? temperatureLinkStatus(event, context, id, evidence) : { eventId: String(event.id ?? ""), temperatureMentionId: id, status: "rejected" as const, reasonCodes: ["UNKNOWN_TEMPERATURE_REFERENCE"] };
      linkAssessments.push(assessed);
      if (assessed.status === "accepted") acceptedIds.push(id);
    }
    return {
      id: event.id,
      eventQuote: context,
      triggerQuote: event.triggerQuote,
      canonicalProcessType: event.canonicalProcessType,
      relationToSintering: event.relationToSintering,
      assertion: event.assertion,
      temperatureMentionIds: unique(acceptedIds),
      inputMaterials: event.inputMaterials,
      outputMaterials: event.outputMaterials,
    };
  });
  if (linkAssessments.some((link) => link.reasonCodes.includes("TEMPERATURE_BOUND_TO_OTHER_PROCESS"))) diagnostics.push("CONFLICTING_PROCESS_TEMPERATURE_LINK_REJECTED");

  const outputIds = new Set(transformedEvents.flatMap((event) => Array.isArray(event.outputMaterials) ? event.outputMaterials.filter(isObject).map((link) => String(link.materialId ?? "")) : []));
  const transformedMaterials = materialsArray.map((material) => ({
    ...material,
    relationToTarget: targetConnected.has(String(material.id)) ? "target"
      : material.relationToTarget === "target" ? outputIds.has(String(material.id)) ? "derived_from_target" : "unclear"
        : material.relationToTarget,
  }));
  const transformed = {
    contract: "sintertrace.event-graph-proposal",
    schemaVersion: "2.0.0",
    temperatureMentions: rawTemperatures,
    materialEntities: transformedMaterials,
    events: transformedEvents,
  };
  const v21 = assessEventGraphProposalV21(targetMaterial, text, transformed);
  let graph = v21.graph;
  const reviewCodes = graph.reviewCodes.filter((code) => code !== "TARGET_IDENTITY_NOT_VERBATIM");
  graph = { ...graph, reviewCodes, status: graph.errors.length > 0 ? "failed" : reviewCodes.length > 0 ? "review_required" : "passed" };
  errors.push(...graph.errors);

  const explicit = graph.events.filter((event) => event.assertion === "affirmed" && ["explicit_sintering", "explicit_equivalence"].includes(event.relationToSintering));
  const contextual = graph.events.filter((event) => event.assertion === "affirmed" && ["contextual_candidate", "unclear"].includes(event.relationToSintering));
  const candidateEventIds = [...explicit, ...contextual].map((event) => event.id);
  let finality: V3Decision;
  if (errors.length > 0) {
    finality = { status: "invalid_output", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds: [], reasonCodes: unique(["V3_VALIDATION_FAILED", ...errors]) };
  } else if (root.inventoryStatus === "complete" && explicit.length > 0 && contextual.length === 0
    && explicit.every((event) => event.temperatureMentionIds.length === 0) && graph.temperatures.length === 0
    && graph.reviewCodes.every((code) => code === "SINTER_TEMPERATURE_MISSING")) {
    finality = { status: "not_found", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds, reasonCodes: ["SINTERING_TEMPERATURE_NOT_REPORTED"] };
  } else if (root.inventoryStatus === "complete" && explicit.length === 0 && contextual.length === 0) {
    finality = { status: "not_found", basis: null, selectedEventId: null, finalTemperatureC: null, candidateEventIds: [], reasonCodes: ["NO_RELEVANT_SINTERING_EVENT"] };
  } else {
    const legacy = deriveFinalityV2(graph);
    finality = { ...legacy, status: legacy.status === "no_candidate" ? "manual_review" : legacy.status } as V3Decision;
    if (root.inventoryStatus !== "complete" && finality.status === "not_found") {
      finality = { ...finality, status: "manual_review", reasonCodes: ["INVENTORY_INCOMPLETE"] };
    }
  }
  return {
    contract: "sintertrace.event-graph-assessment",
    validatorVersion: "3.0.0",
    status: finality.status,
    graph,
    finality,
    temperatureLinks: linkAssessments,
    trustedMaterialRelations: trustedRelations.map((relation) => String(relation.id)),
    diagnostics: unique([...diagnostics, ...v21.diagnostics]),
    errors: unique(errors),
  };
}
