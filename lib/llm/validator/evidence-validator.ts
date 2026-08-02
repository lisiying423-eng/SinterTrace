import { assessEventGraphProposalV33, type EventGraphAssessmentV33 } from "./name-normalization.ts";
import type { V3Decision } from "./structured-proposal.ts";

type AnyObject = Record<string, unknown>;

export interface ExpandedEventContextV34 {
  eventId: string;
  originalContextQuote: string;
  expandedContextQuote: string;
  requiredFlowEvidenceQuotes: string[];
  rule: "unique_same_sentence_flow_context";
}

export interface QuarantinedMaterialRelationV34 {
  relationId: string;
  originalBasis: string;
  downgradedBasis: "model_inferred";
  reasonCode: "INVALID_CLAIMED_TRUSTED_RELATION";
}

export interface NormalizedTargetOutputEvidenceV34 {
  eventId: string;
  materialId: string;
  targetMaterial: string;
  declaredEvidenceQuote: string;
  localFlowEvidenceQuote: string;
  rule: "unique_direct_target_output_variant";
}

export interface EventGraphAssessmentV34 extends Omit<EventGraphAssessmentV33, "validatorVersion"> {
  validatorVersion: "3.4.0";
  expandedEventContexts: ExpandedEventContextV34[];
  quarantinedMaterialRelationIds: string[];
  quarantinedMaterialRelations: QuarantinedMaterialRelationV34[];
  normalizedTargetOutputEvidence: NormalizedTargetOutputEvidenceV34[];
}

function isObject(value: unknown): value is AnyObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalize(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function countOccurrences(text: string, quote: string): number {
  if (!quote) return 0;
  let count = 0;
  let cursor = 0;
  while (cursor <= text.length - quote.length) {
    const index = text.indexOf(quote, cursor);
    if (index < 0) break;
    count += 1;
    cursor = index + 1;
  }
  return count;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sentenceContaining(text: string, quote: string): string | null {
  if (countOccurrences(text, quote) !== 1) return null;
  const startOfQuote = text.indexOf(quote);
  const before = text.slice(0, startOfQuote);
  const candidates = [before.lastIndexOf(". "), before.lastIndexOf(".\n"), before.lastIndexOf("\n")];
  const boundary = Math.max(...candidates);
  let start = boundary < 0 ? 0 : boundary + (before.slice(boundary, boundary + 2) === ". " ? 2 : 1);
  while (/\s/.test(text[start] ?? "")) start += 1;
  const after = text.slice(startOfQuote + quote.length);
  const endMatch = after.match(/[.!?](?=\s|$)/);
  const end = endMatch?.index === undefined ? startOfQuote + quote.length : startOfQuote + quote.length + endMatch.index + 1;
  return text.slice(start, end);
}

function expandUniqueSameSentenceContexts(text: string, proposal: AnyObject): ExpandedEventContextV34[] {
  const changes: ExpandedEventContextV34[] = [];
  for (const event of Array.isArray(proposal.events) ? proposal.events : []) {
    if (!isObject(event)) continue;
    const core = String(event.coreEventQuote ?? "");
    const context = String(event.contextQuote ?? "");
    if (!core || !context || countOccurrences(text, core) !== 1 || countOccurrences(text, context) !== 1 || !context.includes(core)) continue;
    const sentence = sentenceContaining(text, core);
    if (!sentence || sentence === context || !sentence.includes(context)) continue;
    const required = (["inputMaterials", "outputMaterials"] as const).flatMap((field) =>
      (Array.isArray(event[field]) ? event[field] : []).filter(isObject)
        .filter((link) => link.basis === "explicit_local" && typeof link.evidenceQuote === "string" && !context.includes(link.evidenceQuote))
        .map((link) => String(link.evidenceQuote)));
    if (required.length === 0 || !required.every((quote) => countOccurrences(sentence, quote) === 1)) continue;
    event.contextQuote = sentence;
    changes.push({
      eventId: String(event.id ?? ""), originalContextQuote: context, expandedContextQuote: sentence,
      requiredFlowEvidenceQuotes: [...new Set(required)], rule: "unique_same_sentence_flow_context",
    });
  }
  return changes;
}

function claimedTrustedRelationValid(text: string, relation: AnyObject, materialIds: Set<string>): boolean {
  const evidence = String(relation.evidenceQuote ?? "");
  const left = String(relation.leftQuote ?? "");
  const right = String(relation.rightQuote ?? "");
  if (!materialIds.has(String(relation.leftMaterialId)) || !materialIds.has(String(relation.rightMaterialId))) return false;
  if (countOccurrences(text, evidence) === 0 || !evidence.includes(left) || !evidence.includes(right)) return false;
  if (relation.type === "explicit_parenthetical_alias" && relation.basis === "document_explicit") {
    return new RegExp(`${escapeRegex(left)}\\s*\\(\\s*${escapeRegex(right)}\\s*\\)`).test(evidence);
  }
  if (relation.type === "same_composition_form" && relation.basis === "deterministic_form") {
    const formWords = new Set(["powder", "powders", "pellet", "pellets", "disk", "disks", "disc", "discs", "substrate", "sample", "samples", "ceramic", "bulk", "electrolyte", "dense", "fine", "porous", "polycrystalline", "bar", "bars"]);
    const words = right.trim().split(/\s+/);
    return normalize(words[0] ?? "") === normalize(left) && words.slice(1).length > 0
      && words.slice(1).every((word) => formWords.has(word.toLowerCase().replace(/[^a-z]/g, "")));
  }
  return false;
}

function quarantineInvalidClaimedTrustedRelations(text: string, proposal: AnyObject): QuarantinedMaterialRelationV34[] {
  const materialIds = new Set((Array.isArray(proposal.materialEntities) ? proposal.materialEntities : [])
    .filter(isObject).map((material) => String(material.id ?? "")));
  const changes: QuarantinedMaterialRelationV34[] = [];
  for (const relation of Array.isArray(proposal.materialRelations) ? proposal.materialRelations : []) {
    if (!isObject(relation) || !["document_explicit", "deterministic_form"].includes(String(relation.basis))) continue;
    if (claimedTrustedRelationValid(text, relation, materialIds)) continue;
    const originalBasis = String(relation.basis);
    relation.basis = "model_inferred";
    changes.push({
      relationId: String(relation.id ?? ""), originalBasis, downgradedBasis: "model_inferred",
      reasonCode: "INVALID_CLAIMED_TRUSTED_RELATION",
    });
  }
  return changes;
}

function stripLeadingArticle(value: string): string | null {
  return value.match(/^(?:the|a|an|this|that|these|those)\s+(.+)$/i)?.[1] ?? null;
}

function normalizeDirectTargetOutputs(targetMaterial: string, text: string, proposal: AnyObject): NormalizedTargetOutputEvidenceV34[] {
  const materials = new Map<string, AnyObject>();
  for (const material of Array.isArray(proposal.materialEntities) ? proposal.materialEntities : []) {
    if (isObject(material) && typeof material.id === "string") materials.set(material.id, material);
  }
  const changes: NormalizedTargetOutputEvidenceV34[] = [];
  for (const event of Array.isArray(proposal.events) ? proposal.events : []) {
    if (!isObject(event) || event.assertion !== "affirmed"
      || !["explicit_sintering", "explicit_equivalence"].includes(String(event.relationToSintering))) continue;
    const core = String(event.coreEventQuote ?? "");
    if (countOccurrences(text, core) !== 1) continue;
    for (const link of Array.isArray(event.outputMaterials) ? event.outputMaterials : []) {
      if (!isObject(link) || link.basis !== "explicit_local" || typeof link.materialId !== "string" || typeof link.evidenceQuote !== "string") continue;
      const material = materials.get(link.materialId);
      if (!material || material.relationToTarget !== "target" || !Array.isArray(material.evidenceQuotes)) continue;
      const declared = material.evidenceQuotes.find((quote) => typeof quote === "string"
        && normalize(stripLeadingArticle(quote) ?? "") === normalize(targetMaterial)
        && countOccurrences(text, quote) === 1);
      if (typeof declared !== "string" || countOccurrences(text, targetMaterial) !== 1
        || countOccurrences(core, link.evidenceQuote) !== 1 || !link.evidenceQuote.includes(declared)) continue;
      if (!material.evidenceQuotes.includes(targetMaterial)) material.evidenceQuotes.push(targetMaterial);
      if (!material.evidenceQuotes.includes(link.evidenceQuote)) material.evidenceQuotes.push(link.evidenceQuote);
      changes.push({
        eventId: String(event.id ?? ""), materialId: link.materialId, targetMaterial,
        declaredEvidenceQuote: declared, localFlowEvidenceQuote: link.evidenceQuote,
        rule: "unique_direct_target_output_variant",
      });
    }
  }
  return changes;
}

function safeTemperatureNotReported(proposal: AnyObject, assessment: EventGraphAssessmentV33, normalizedOutputs: NormalizedTargetOutputEvidenceV34[]): V3Decision | null {
  if (assessment.errors.length > 0 || proposal.inventoryStatus !== "complete" || normalizedOutputs.length === 0) return null;
  const events = (Array.isArray(proposal.events) ? proposal.events : []).filter(isObject);
  const explicit = events.filter((event) => event.assertion === "affirmed"
    && ["explicit_sintering", "explicit_equivalence"].includes(String(event.relationToSintering)));
  const contextual = events.filter((event) => event.assertion === "affirmed"
    && ["contextual_candidate", "unclear"].includes(String(event.relationToSintering)));
  const temperatures = Array.isArray(proposal.temperatureMentions) ? proposal.temperatureMentions : [];
  if (explicit.length !== 1 || contextual.length !== 0 || temperatures.length !== 0
    || (Array.isArray(explicit[0].temperatureLinks) && explicit[0].temperatureLinks.length !== 0)
    || !assessment.graph.events.some((event) => event.id === explicit[0].id)) return null;
  return {
    status: "not_found", basis: null, selectedEventId: null, finalTemperatureC: null,
    candidateEventIds: [String(explicit[0].id ?? "")], reasonCodes: ["SINTERING_TEMPERATURE_NOT_REPORTED"],
  };
}

export function assessEventGraphProposalV34(targetMaterial: string, text: string, proposal: unknown): EventGraphAssessmentV34 {
  const copy = isObject(proposal) ? structuredClone(proposal) : proposal;
  const root = isObject(copy) ? copy : {};
  const expandedEventContexts = expandUniqueSameSentenceContexts(text, root);
  const quarantinedMaterialRelations = quarantineInvalidClaimedTrustedRelations(text, root);
  const normalizedTargetOutputEvidence = normalizeDirectTargetOutputs(targetMaterial, text, root);
  const base = assessEventGraphProposalV33(targetMaterial, text, copy);
  const notReported = safeTemperatureNotReported(root, base, normalizedTargetOutputEvidence);
  const finality = notReported ?? base.finality;
  return {
    ...base,
    validatorVersion: "3.4.0",
    status: finality.status,
    finality,
    expandedEventContexts,
    quarantinedMaterialRelationIds: quarantinedMaterialRelations.map((item) => item.relationId),
    quarantinedMaterialRelations,
    normalizedTargetOutputEvidence,
    diagnostics: [...new Set([
      ...base.diagnostics,
      ...(expandedEventContexts.length > 0 ? ["V34_UNIQUE_SAME_SENTENCE_CONTEXT_EXPANDED"] : []),
      ...(quarantinedMaterialRelations.length > 0 ? ["V34_INVALID_TRUSTED_RELATION_QUARANTINED"] : []),
      ...(normalizedTargetOutputEvidence.length > 0 ? ["V34_UNIQUE_DIRECT_TARGET_OUTPUT_VARIANT_ACCEPTED"] : []),
      ...(notReported ? ["V34_SAFE_TEMPERATURE_NOT_REPORTED"] : []),
    ])],
  };
}
