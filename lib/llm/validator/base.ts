import { createHash } from "node:crypto";

export const PROCESS_TYPES = [
  "sintering", "pre_sintering", "firing", "calcination", "annealing",
  "heat_treatment", "drying", "measurement", "other", "unclear",
] as const;

export const SINTERING_RELATIONS = [
  "explicit_sintering", "explicit_equivalence", "contextual_candidate",
  "not_sintering", "unclear",
] as const;

export const ASSERTIONS = ["affirmed", "negated", "hypothetical", "cited", "unclear"] as const;
export const TARGET_RELATIONS = ["target", "derived_from_target", "other_material", "unclear"] as const;
export const FLOW_BASES = ["explicit_local", "explicit_coreference", "process_continuity", "unclear"] as const;

type ProcessType = typeof PROCESS_TYPES[number];
type SinteringRelation = typeof SINTERING_RELATIONS[number];
type Assertion = typeof ASSERTIONS[number];
type TargetRelation = typeof TARGET_RELATIONS[number];
type FlowBasis = typeof FLOW_BASES[number];

interface Span { start: number; end: number; quote: string }
interface RawTemperature { id: string; evidenceQuote: string }
interface RawMaterial { id: string; canonicalName: string | null; evidenceQuotes: string[]; relationToTarget: TargetRelation }
interface RawFlowLink { materialId: string; evidenceQuote: string; basis: FlowBasis }
interface RawEvent {
  id: string;
  eventQuote: string;
  triggerQuote: string;
  canonicalProcessType: ProcessType;
  relationToSintering: SinteringRelation;
  assertion: Assertion;
  temperatureMentionIds: string[];
  inputMaterials: RawFlowLink[];
  outputMaterials: RawFlowLink[];
}

export interface ValidatedEventGraph {
  contract: "sintertrace.validated-event-graph";
  schemaVersion: "1.0.0";
  sourceSha256: string;
  targetMaterial: string;
  status: "passed" | "review_required" | "failed";
  errors: string[];
  reviewCodes: string[];
  temperatures: Array<RawTemperature & {
    spans: Span[];
    rawValues: number[];
    rawUnit: "C" | "K" | "F";
    shape: "single" | "range" | "series";
    normalizedValuesC: number[];
  }>;
  materials: Array<RawMaterial & { spans: Span[] }>;
  events: Array<RawEvent & { eventSpan: Span; triggerSpan: Span }>;
}

const ROOT_KEYS = ["contract", "schemaVersion", "temperatureMentions", "materialEntities", "events"];
const EVENT_KEYS = ["id", "eventQuote", "triggerQuote", "canonicalProcessType", "relationToSintering", "assertion", "temperatureMentionIds", "inputMaterials", "outputMaterials"];

function unique(values: string[]): string[] { return [...new Set(values)]; }
function isObject(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function enumValue<T extends readonly string[]>(allowed: T, value: unknown): value is T[number] {
  return typeof value === "string" && allowed.includes(value as T[number]);
}
function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function normalizedMaterial(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
function spans(text: string, quote: string, base = 0): Span[] {
  const result: Span[] = [];
  if (!quote) return result;
  let cursor = 0;
  while (cursor <= text.length - quote.length) {
    const start = text.indexOf(quote, cursor);
    if (start < 0) break;
    result.push({ start: base + start, end: base + start + quote.length, quote });
    cursor = start + 1;
  }
  return result;
}

function parseTemperature(quote: string) {
  const unitMatch = quote.match(/(?:°\s*)?([CFK])\b|\b(Celsius|Fahrenheit|Kelvin)\b|\bdeg\s*([CFK])\b/i);
  const token = (unitMatch?.[1] ?? unitMatch?.[2] ?? unitMatch?.[3] ?? "").toLowerCase();
  if (!token) return null;
  const rawUnit: "C" | "K" | "F" = token.startsWith("c") ? "C" : token.startsWith("f") ? "F" : "K";
  const rawValues = [...quote.matchAll(/[-+]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g)]
    .map((match) => {
      let token = match[0];
      if (/^[+-]/.test(token) && (match.index ?? 0) > 0) {
        const previousNonSpace = quote.slice(0, match.index).trimEnd().at(-1);
        if (previousNonSpace && /\d/.test(previousNonSpace)) token = token.slice(1);
      }
      return Number(token.replaceAll(",", ""));
    });
  if (rawValues.length === 0) return null;
  const range = rawValues.length > 1 && /(?:\d)\s*(?:-|–|—|~|to)\s*(?:[-+]?\d)|\bbetween\b/i.test(quote);
  const shape = rawValues.length === 1 ? "single" : range ? "range" : "series";
  const normalizedValuesC = rawValues.map((value) => Number((rawUnit === "C" ? value : rawUnit === "K" ? value - 273.15 : (value - 32) * 5 / 9).toFixed(6)));
  return { rawValues, rawUnit, shape, normalizedValuesC } as const;
}

function parseLinks(value: unknown, errors: string[]): RawFlowLink[] {
  if (!Array.isArray(value)) { errors.push("FLOW_LINKS_NOT_ARRAY"); return []; }
  const links: RawFlowLink[] = [];
  for (const item of value) {
    if (!isObject(item) || !hasOnlyKeys(item, ["materialId", "evidenceQuote", "basis"])) { errors.push("INVALID_FLOW_LINK"); continue; }
    if (typeof item.materialId !== "string" || typeof item.evidenceQuote !== "string" || !enumValue(FLOW_BASES, item.basis)) {
      errors.push("INVALID_FLOW_LINK"); continue;
    }
    links.push({ materialId: item.materialId, evidenceQuote: item.evidenceQuote, basis: item.basis });
  }
  return links;
}

export function validateEventGraphProposal(targetMaterial: string, text: string, proposal: unknown): ValidatedEventGraph {
  const errors: string[] = [];
  const reviewCodes: string[] = [];
  const temperatures: ValidatedEventGraph["temperatures"] = [];
  const materials: ValidatedEventGraph["materials"] = [];
  const events: ValidatedEventGraph["events"] = [];
  if (!targetMaterial.trim()) errors.push("MISSING_TARGET_MATERIAL");
  if (!isObject(proposal)) errors.push("ROOT_NOT_OBJECT");
  const root = isObject(proposal) ? proposal : {};
  if (!hasOnlyKeys(root, ROOT_KEYS)) errors.push("UNKNOWN_PROPERTY");
  if (root.contract !== "sintertrace.event-graph-proposal") errors.push("CONTRACT_MISMATCH");
  if (root.schemaVersion !== "1.0.0") errors.push("SCHEMA_VERSION_MISMATCH");

  const temperatureIds = new Set<string>();
  if (!Array.isArray(root.temperatureMentions)) errors.push("TEMPERATURES_NOT_ARRAY");
  for (const item of Array.isArray(root.temperatureMentions) ? root.temperatureMentions : []) {
    if (!isObject(item) || !hasOnlyKeys(item, ["id", "evidenceQuote"]) || typeof item.id !== "string" || !/^t[1-9]\d*$/.test(item.id) || temperatureIds.has(item.id) || typeof item.evidenceQuote !== "string" || !item.evidenceQuote) {
      errors.push("INVALID_TEMPERATURE"); continue;
    }
    const located = spans(text, item.evidenceQuote);
    if (located.length === 0) errors.push("TEMPERATURE_QUOTE_NOT_VERBATIM");
    const parsed = parseTemperature(item.evidenceQuote);
    if (!parsed) { errors.push("TEMPERATURE_NOT_PARSEABLE"); continue; }
    temperatureIds.add(item.id);
    temperatures.push({ id: item.id, evidenceQuote: item.evidenceQuote, spans: located, ...parsed });
  }

  const materialIds = new Set<string>();
  if (!Array.isArray(root.materialEntities)) errors.push("MATERIALS_NOT_ARRAY");
  for (const item of Array.isArray(root.materialEntities) ? root.materialEntities : []) {
    const valid = isObject(item) && hasOnlyKeys(item, ["id", "canonicalName", "evidenceQuotes", "relationToTarget"])
      && typeof item.id === "string" && /^m[1-9]\d*$/.test(item.id) && !materialIds.has(item.id)
      && (typeof item.canonicalName === "string" || item.canonicalName === null)
      && Array.isArray(item.evidenceQuotes) && item.evidenceQuotes.length > 0 && item.evidenceQuotes.every((quote) => typeof quote === "string" && quote.length > 0)
      && enumValue(TARGET_RELATIONS, item.relationToTarget);
    if (!valid) { errors.push("INVALID_MATERIAL"); continue; }
    const quotes = unique(item.evidenceQuotes as string[]);
    const located = quotes.flatMap((quote) => spans(text, quote));
    if (located.length === 0 || quotes.some((quote) => spans(text, quote).length === 0)) errors.push("MATERIAL_QUOTE_NOT_VERBATIM");
    if (item.relationToTarget === "unclear") reviewCodes.push("TARGET_RELATION_UNCLEAR");
    materialIds.add(item.id as string);
    materials.push({ id: item.id as string, canonicalName: item.canonicalName as string | null, evidenceQuotes: quotes, relationToTarget: item.relationToTarget as TargetRelation, spans: located });
  }
  const normalizedTarget = normalizedMaterial(targetMaterial);
  const targetEntities = materials.filter((material) => material.relationToTarget === "target");
  if (targetEntities.length === 0) reviewCodes.push("TARGET_ENTITY_MISSING");
  for (const material of targetEntities) {
    const candidates = [material.canonicalName ?? "", ...material.evidenceQuotes].map(normalizedMaterial).filter(Boolean);
    if (!normalizedTarget || !candidates.some((candidate) => candidate.includes(normalizedTarget) || normalizedTarget.includes(candidate))) {
      reviewCodes.push("TARGET_IDENTITY_NOT_VERBATIM");
    }
  }

  const eventIds = new Set<string>();
  if (!Array.isArray(root.events)) errors.push("EVENTS_NOT_ARRAY");
  for (const item of Array.isArray(root.events) ? root.events : []) {
    const structurallyValid = isObject(item) && hasOnlyKeys(item, EVENT_KEYS)
      && typeof item.id === "string" && /^e[1-9]\d*$/.test(item.id) && !eventIds.has(item.id)
      && typeof item.eventQuote === "string" && item.eventQuote.length > 0
      && typeof item.triggerQuote === "string" && item.triggerQuote.length > 0
      && enumValue(PROCESS_TYPES, item.canonicalProcessType)
      && enumValue(SINTERING_RELATIONS, item.relationToSintering)
      && enumValue(ASSERTIONS, item.assertion)
      && Array.isArray(item.temperatureMentionIds) && item.temperatureMentionIds.every((id) => typeof id === "string");
    if (!structurallyValid) { errors.push("INVALID_EVENT"); continue; }
    const eventLocated = spans(text, item.eventQuote as string);
    if (eventLocated.length !== 1) {
      errors.push(eventLocated.length === 0 ? "EVENT_QUOTE_NOT_VERBATIM" : "EVENT_QUOTE_NOT_UNIQUE");
      continue;
    }
    const triggerLocated = spans(item.eventQuote as string, item.triggerQuote as string, eventLocated[0].start);
    if (triggerLocated.length !== 1) {
      errors.push(triggerLocated.length === 0 ? "TRIGGER_NOT_IN_EVENT" : "TRIGGER_NOT_UNIQUE_IN_EVENT");
      continue;
    }
    const inputMaterials = parseLinks(item.inputMaterials, errors);
    const outputMaterials = parseLinks(item.outputMaterials, errors);
    const temperatureMentionIds = unique(item.temperatureMentionIds as string[]);
    for (const id of temperatureMentionIds) {
      if (!temperatureIds.has(id)) { errors.push("UNKNOWN_TEMPERATURE_REFERENCE"); continue; }
      const temperature = temperatures.find((candidate) => candidate.id === id);
      if (!temperature || spans(item.eventQuote as string, temperature.evidenceQuote).length !== 1) {
        errors.push("TEMPERATURE_NOT_UNIQUE_IN_EVENT");
      }
    }
    for (const link of [...inputMaterials, ...outputMaterials]) {
      const material = materials.find((candidate) => candidate.id === link.materialId);
      if (!material) { errors.push("UNKNOWN_MATERIAL_REFERENCE"); continue; }
      if (!material.evidenceQuotes.includes(link.evidenceQuote)) errors.push("FLOW_EVIDENCE_NOT_DECLARED");
      const local = spans(item.eventQuote as string, link.evidenceQuote, eventLocated[0].start);
      if (link.basis === "explicit_local" && local.length !== 1) errors.push("LOCAL_FLOW_EVIDENCE_NOT_UNIQUE");
      if (link.basis !== "explicit_local") reviewCodes.push("INFERRED_MATERIAL_FLOW");
    }
    if (item.assertion !== "affirmed") reviewCodes.push("NON_AFFIRMED_EVENT");
    if (item.canonicalProcessType === "unclear" || item.relationToSintering === "unclear" || item.relationToSintering === "contextual_candidate") reviewCodes.push("PROCESS_SEMANTICS_UNRESOLVED");
    if ((item.relationToSintering === "explicit_sintering" || item.canonicalProcessType === "sintering") && !/sinter/i.test(item.triggerQuote as string)) {
      reviewCodes.push("UNSUPPORTED_SINTERING_CLASSIFICATION");
    }
    if (item.relationToSintering === "explicit_equivalence" && !/sinter/i.test(item.eventQuote as string)) {
      reviewCodes.push("UNSUPPORTED_SINTERING_CLASSIFICATION");
    }
    if (item.canonicalProcessType === "sintering" && item.relationToSintering === "not_sintering") {
      reviewCodes.push("PROCESS_SEMANTICS_UNRESOLVED");
    }
    if (item.relationToSintering === "explicit_sintering" && outputMaterials.length === 0) reviewCodes.push("SINTER_OUTPUT_MISSING");
    if (item.relationToSintering === "explicit_sintering" && temperatureMentionIds.length === 0) reviewCodes.push("SINTER_TEMPERATURE_MISSING");
    eventIds.add(item.id as string);
    events.push({
      id: item.id as string,
      eventQuote: item.eventQuote as string,
      triggerQuote: item.triggerQuote as string,
      canonicalProcessType: item.canonicalProcessType as ProcessType,
      relationToSintering: item.relationToSintering as SinteringRelation,
      assertion: item.assertion as Assertion,
      temperatureMentionIds,
      inputMaterials,
      outputMaterials,
      eventSpan: eventLocated[0],
      triggerSpan: triggerLocated[0],
    });
  }

  const producingEvents = new Map<string, RawEvent[]>();
  for (const event of events) {
    for (const output of event.outputMaterials) {
      const producers = producingEvents.get(output.materialId) ?? [];
      producers.push(event);
      producingEvents.set(output.materialId, producers);
    }
  }
  const rootsForMaterial = (materialId: string, visiting = new Set<string>()): Set<string> => {
    if (visiting.has(materialId)) { errors.push("MATERIAL_FLOW_CYCLE"); return new Set(); }
    const producers = producingEvents.get(materialId) ?? [];
    if (producers.length === 0) return new Set([materialId]);
    const roots = new Set<string>();
    const next = new Set(visiting).add(materialId);
    for (const producer of producers) {
      for (const input of producer.inputMaterials) {
        for (const root of rootsForMaterial(input.materialId, next)) roots.add(root);
      }
    }
    return roots;
  };
  for (const event of events.filter((candidate) => candidate.assertion === "affirmed" && ["explicit_sintering", "explicit_equivalence"].includes(candidate.relationToSintering))) {
    const roots = new Set<string>();
    for (const input of event.inputMaterials) {
      for (const root of rootsForMaterial(input.materialId)) roots.add(root);
    }
    const linkedToTarget = [...roots].some((id) => materials.find((material) => material.id === id)?.relationToTarget === "target");
    if (!linkedToTarget) reviewCodes.push("TARGET_FLOW_NOT_ESTABLISHED");
  }

  const dedupedErrors = unique(errors);
  const dedupedReview = unique(reviewCodes);
  return {
    contract: "sintertrace.validated-event-graph",
    schemaVersion: "1.0.0",
    sourceSha256: createHash("sha256").update(text, "utf8").digest("hex"),
    targetMaterial,
    status: dedupedErrors.length > 0 ? "failed" : dedupedReview.length > 0 ? "review_required" : "passed",
    errors: dedupedErrors,
    reviewCodes: dedupedReview,
    temperatures,
    materials,
    events,
  };
}
