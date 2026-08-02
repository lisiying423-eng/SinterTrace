import { assessEventGraphProposalV32, type EventGraphAssessmentV32 } from "./candidate-quarantine.ts";

type AnyObject = Record<string, unknown>;

export interface NormalizedFlowEvidenceV33 {
  eventId: string;
  materialId: string;
  field: "inputMaterials" | "outputMaterials";
  declaredEvidenceQuote: string;
  localFlowEvidenceQuote: string;
  rule: "unique_core_article_variant";
}

export interface EventGraphAssessmentV33 extends Omit<EventGraphAssessmentV32, "validatorVersion"> {
  validatorVersion: "3.3.0";
  normalizedFlowEvidence: NormalizedFlowEvidenceV33[];
}

function isObject(value: unknown): value is AnyObject {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function occurrences(text: string, quote: string): number {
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

function stripLeadingArticle(value: string): string | null {
  const match = value.match(/^(?:the|a|an|this|that|these|those)\s+(.+)$/i);
  return match?.[1] ?? null;
}

function normalizeTokenText(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en-US").replace(/\s+/g, " ");
}

export function normalizeArticleVariantFlowEvidenceV33(text: string, proposal: unknown) {
  if (!isObject(proposal)) return { proposal, normalizedFlowEvidence: [] as NormalizedFlowEvidenceV33[] };
  const copy = structuredClone(proposal);
  const materials = new Map<string, AnyObject>();
  for (const material of Array.isArray(copy.materialEntities) ? copy.materialEntities : []) {
    if (isObject(material) && typeof material.id === "string") materials.set(material.id, material);
  }
  const normalizedFlowEvidence: NormalizedFlowEvidenceV33[] = [];
  for (const event of Array.isArray(copy.events) ? copy.events : []) {
    if (!isObject(event)) continue;
    const core = String(event.coreEventQuote ?? "");
    for (const field of ["inputMaterials", "outputMaterials"] as const) {
      for (const link of Array.isArray(event[field]) ? event[field] : []) {
        if (!isObject(link) || link.basis !== "explicit_local" || typeof link.materialId !== "string" || typeof link.evidenceQuote !== "string") continue;
        const material = materials.get(link.materialId);
        if (!material || !Array.isArray(material.evidenceQuotes) || material.evidenceQuotes.includes(link.evidenceQuote)) continue;
        const stripped = stripLeadingArticle(link.evidenceQuote);
        if (!stripped || occurrences(text, link.evidenceQuote) !== 1 || occurrences(core, link.evidenceQuote) !== 1) continue;
        const canonical = typeof material.canonicalName === "string" ? normalizeTokenText(material.canonicalName) : null;
        const declared = material.evidenceQuotes.find((quote) => typeof quote === "string"
          && normalizeTokenText(quote) === normalizeTokenText(stripped)
          && canonical === normalizeTokenText(quote));
        if (typeof declared !== "string") continue;
        material.evidenceQuotes.push(link.evidenceQuote);
        normalizedFlowEvidence.push({
          eventId: String(event.id ?? ""), materialId: link.materialId, field,
          declaredEvidenceQuote: declared, localFlowEvidenceQuote: link.evidenceQuote,
          rule: "unique_core_article_variant",
        });
      }
    }
  }
  return { proposal: copy, normalizedFlowEvidence };
}

export function assessEventGraphProposalV33(targetMaterial: string, text: string, proposal: unknown): EventGraphAssessmentV33 {
  const normalized = normalizeArticleVariantFlowEvidenceV33(text, proposal);
  const base = assessEventGraphProposalV32(targetMaterial, text, normalized.proposal);
  return {
    ...base,
    validatorVersion: "3.3.0",
    normalizedFlowEvidence: normalized.normalizedFlowEvidence,
    diagnostics: [...new Set([
      ...base.diagnostics,
      ...(normalized.normalizedFlowEvidence.length > 0 ? ["V33_UNIQUE_CORE_ARTICLE_VARIANT_ACCEPTED"] : []),
    ])],
  };
}
