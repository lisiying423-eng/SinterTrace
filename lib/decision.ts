import type {
  CandidateEvent,
  EvidenceStrength,
  MachineDecision,
  P1Analysis,
  P2Record,
  P2Response,
  ReasonCode,
  TemperatureExpression,
  EvidenceSpan,
} from "./domain.ts";
import { analyzeP1 } from "./events.ts";
import { buildEvidence, evidenceIdsForEvents, sha256Utf8 } from "./evidence.ts";

interface DecisionContext {
  analysis: P1Analysis;
  temperatures: Map<string, TemperatureExpression>;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function expressionFor(context: DecisionContext, event: CandidateEvent): TemperatureExpression {
  const expression = context.temperatures.get(event.temperatureExpressionId);
  if (!expression) throw new Error(`${event.id}: missing temperature expression`);
  return expression;
}

function makeDecision(
  context: DecisionContext,
  status: MachineDecision["status"],
  reasons: ReasonCode[],
  selected: CandidateEvent | null,
  suggested: CandidateEvent[],
  strength: EvidenceStrength,
): MachineDecision {
  const relevant = unique([...(selected ? [selected] : []), ...suggested]);
  const temperature = selected ? expressionFor(context, selected).normalizedValuesC[0] : null;
  return {
    status,
    finalTemperatureC: status === "confirmed" ? (temperature ?? null) : null,
    selectedCandidateEventId: status === "confirmed" ? selected?.id ?? null : null,
    suggestedCandidateEventIds: relevant.map((item) => item.id),
    primaryEvidenceSpanIds: evidenceIdsForEvents(context.analysis, relevant.map((item) => item.id)),
    evidenceStrength: strength,
    reasonCodes: unique(reasons),
    decidedBy: "rules",
  };
}

function shapeReason(expression: TemperatureExpression): ReasonCode | null {
  if (expression.shape === "series") return "TEMPERATURE_SERIES";
  if (expression.shape === "range") return "TEMPERATURE_RANGE";
  if (expression.shape === "uncertainty") return "TEMPERATURE_UNCERTAINTY";
  if (expression.shape === "rate") return "NON_ABSOLUTE_TEMPERATURE";
  return null;
}

function looksLikeOtherMaterialConflict(analysis: P1Analysis, event: CandidateEvent): boolean {
  const sentence = analysis.sentences.find((item) => item.id === event.sentenceId)?.quote ?? "";
  return /\b(?:reference|other)[-\s]?[A-Z0-9]/i.test(sentence);
}

function looksLikeUnresolvedCoreference(analysis: P1Analysis, event: CandidateEvent): boolean {
  const sentence = analysis.sentences.find((item) => item.id === event.sentenceId)?.quote.trim() ?? "";
  return /^(?:the\s+)?(?:pellets?|samples?|precursors?|powders?|ceramics?)\b/i.test(sentence);
}

function decide(context: DecisionContext): MachineDecision {
  const { analysis } = context;
  const events = analysis.events;
  const unsupported = /-?\d+(?:\.\d+)?\s*(?:°|掳)\s*R(?![A-Za-z])/i.test(analysis.text);
  const ratePresent = analysis.temperatureExpressions.some((item) => item.shape === "rate");
  const sintering = events.filter((item) => item.process === "sintering");
  const affirmed = sintering.filter((item) => item.assertion === "affirmed");
  const negated = sintering.filter((item) => item.assertion === "negated");
  const hypothetical = sintering.filter((item) => item.assertion === "hypothetical");
  const cited = sintering.filter((item) => item.assertion === "cited");

  if (unsupported) {
    return makeDecision(context, "manual_review", ["UNSUPPORTED_UNIT"], null, [], "moderate");
  }

  if (affirmed.length === 0) {
    if (negated.length > 0) {
      return makeDecision(context, "not_found", ["NEGATED_SINTERING"], null, negated, "strong");
    }
    if (hypothetical.length > 0) {
      return makeDecision(context, "manual_review", ["HYPOTHETICAL_CONDITION"], null, hypothetical, "strong");
    }
    if (cited.length > 0) {
      return makeDecision(context, "manual_review", ["CITED_OTHER_WORK"], null, cited, "strong");
    }
    const calcination = events.filter((item) => item.process === "calcination");
    if (calcination.length > 0) {
      return makeDecision(context, "manual_review", ["ONLY_CALCINATION_FOUND"], null, calcination, "moderate");
    }
    const ambiguous = events.filter((item) =>
      item.process === "firing" || item.process === "heat_treatment" || item.process === "unknown"
    );
    if (ambiguous.length > 0) {
      if (ratePresent && ambiguous.every((item) => expressionFor(context, item).shape === "rate")) {
        return makeDecision(
          context,
          "not_found",
          ["NON_ABSOLUTE_TEMPERATURE", "NO_SINTERING_EVENT"],
          null,
          ambiguous,
          "moderate",
        );
      }
      const reasons: ReasonCode[] = ["PROCESS_TYPE_AMBIGUOUS"];
      if (ambiguous.some((item) => item.process === "heat_treatment")) reasons.unshift("NO_SINTERING_EVENT");
      return makeDecision(context, "manual_review", reasons, null, ambiguous, "moderate");
    }
    const drying = events.filter((item) => item.process === "drying");
    if (drying.length > 0) {
      return makeDecision(context, "manual_review", ["ONLY_DRYING_FOUND"], null, drying, "moderate");
    }
    return makeDecision(
      context,
      "not_found",
      analysis.temperatureExpressions.length === 0 ? ["NO_TEMPERATURE_FOUND"] : ["NO_SINTERING_EVENT"],
      null,
      [],
      "none",
    );
  }

  const assertionBlocked = [...hypothetical, ...cited];
  if (assertionBlocked.length > 0 && affirmed.length === 0) {
    const reason = hypothetical.length > 0 ? "HYPOTHETICAL_CONDITION" : "CITED_OTHER_WORK";
    return makeDecision(context, "manual_review", [reason], null, assertionBlocked, "strong");
  }

  const shaped = affirmed.filter((item) => expressionFor(context, item).shape !== "single");
  if (shaped.length > 0) {
    const reasons = shaped
      .map((item) => shapeReason(expressionFor(context, item)))
      .filter((item): item is ReasonCode => item !== null);
    if (shaped.some((item) => expressionFor(context, item).shape === "series")) {
      reasons.push("MULTIPLE_SINTERING_TEMPERATURES");
    }
    if (/\brespectively\b/i.test(analysis.text)) reasons.push("TARGET_AMBIGUOUS");
    return makeDecision(context, "manual_review", reasons, null, shaped, "strong");
  }

  if (hypothetical.length > 0) {
    return makeDecision(context, "manual_review", ["HYPOTHETICAL_CONDITION"], null, hypothetical, "strong");
  }
  if (cited.length > 0) {
    return makeDecision(context, "manual_review", ["CITED_OTHER_WORK"], null, cited, "strong");
  }

  const finalEvents = affirmed.filter((item) => item.stage === "final");
  const directEvents = affirmed.filter(
    (item) => item.targetLink.kind === "same_clause" || item.targetLink.kind === "same_sentence",
  );
  if (affirmed.length > 1 && finalEvents.length === 0 && /\b(?:again|reground)\b/i.test(analysis.text)) {
    return makeDecision(context, "manual_review", ["FINAL_STAGE_UNCLEAR"], null, affirmed, "strong");
  }
  let selected: CandidateEvent | null = null;
  if (finalEvents.length === 1) selected = finalEvents[0];
  else if (directEvents.filter((item) => item.targetLink.kind === "same_clause").length === 1) {
    selected = directEvents.find((item) => item.targetLink.kind === "same_clause") ?? null;
  } else if (affirmed.length === 1 && directEvents.length === 1) selected = directEvents[0];

  if (!selected && affirmed.length > 1) {
    return makeDecision(
      context,
      "manual_review",
      ["FINAL_STAGE_UNCLEAR", "MULTIPLE_SINTERING_TEMPERATURES"],
      null,
      affirmed,
      "strong",
    );
  }

  if (!selected) {
    const candidate = affirmed[0];
    if (candidate.targetLink.kind === "adjacent_sentence") {
      if (/\bsintering\s+was\s+performed\b/i.test(analysis.sentences.find((item) => item.id === candidate.sentenceId)?.quote ?? "")) {
        selected = candidate;
      } else if (looksLikeOtherMaterialConflict(analysis, candidate)) {
        return makeDecision(context, "manual_review", ["OTHER_MATERIAL_CONFLICT"], null, [candidate], "weak");
      } else if (looksLikeUnresolvedCoreference(analysis, candidate)) {
        return makeDecision(context, "manual_review", ["COREFERENCE_UNRESOLVED"], null, [candidate], "weak");
      } else {
        return makeDecision(context, "manual_review", ["TARGET_LINK_WEAK"], null, [candidate], "weak");
      }
    } else if (candidate.targetLink.kind === "none") {
      return makeDecision(
        context,
        "manual_review",
        ["TARGET_NOT_FOUND", "TARGET_LINK_WEAK"],
        null,
        [candidate],
        "weak",
      );
    } else {
      selected = candidate;
    }
  }

  const reasons: ReasonCode[] = [];
  if (affirmed.length === 1) reasons.push("UNIQUE_EXPLICIT_SINTERING");
  if (selected.stage === "final") reasons.push("EXPLICIT_FINAL_MARKER");
  if (selected.targetLink.kind === "same_clause" || selected.targetLink.kind === "same_sentence") {
    reasons.push("TARGET_LINK_DIRECT");
  } else {
    reasons.push("TARGET_LINK_CONTEXTUAL");
  }
  if (ratePresent) reasons.push("NON_ABSOLUTE_TEMPERATURE");
  const strength = selected.targetLink.kind === "adjacent_sentence"
    ? "moderate"
    : selected.targetLink.strength;
  return makeDecision(context, "confirmed", reasons, selected, [selected], strength);
}

function passesPostValidation(
  analysis: P1Analysis,
  evidenceSpans: EvidenceSpan[],
  decision: MachineDecision,
): boolean {
  if (evidenceSpans.some((item) =>
    item.span.quote !== analysis.text.slice(item.span.start, item.span.end)
    || item.quoteSha256 !== sha256Utf8(item.span.quote)
  )) return false;
  if (decision.status !== "confirmed") return decision.finalTemperatureC === null;

  const event = analysis.events.find((item) => item.id === decision.selectedCandidateEventId);
  if (!event || event.process !== "sintering" || event.assertion !== "affirmed") return false;
  const temperature = analysis.temperatureExpressions.find(
    (item) => item.id === event.temperatureExpressionId,
  );
  if (!temperature || temperature.shape !== "single" || temperature.normalizedValuesC.length !== 1) {
    return false;
  }
  if (decision.finalTemperatureC !== temperature.normalizedValuesC[0]) return false;
  const evidenceById = new Map(evidenceSpans.map((item) => [item.id, item]));
  const primary = decision.primaryEvidenceSpanIds.map((id) => evidenceById.get(id));
  if (primary.some((item) => item === undefined)) return false;
  return ["material", "process", "temperature"].every((kind) =>
    primary.some((item) => item?.kind === kind)
  );
}

export function analyzeP2(targetMaterial: string, text: string): P2Response {
  const validationReasons: Array<"MISSING_TARGET" | "MISSING_TEXT"> = [];
  if (!targetMaterial.trim()) validationReasons.push("MISSING_TARGET");
  if (!text.trim()) validationReasons.push("MISSING_TEXT");
  if (validationReasons.length > 0) {
    return {
      ok: false,
      contract: "sintertrace.analysis-error",
      schemaVersion: "2.0.0",
      reasonCodes: validationReasons,
    };
  }

  const analysis = analyzeP1(targetMaterial, text);
  const context: DecisionContext = {
    analysis,
    temperatures: new Map(analysis.temperatureExpressions.map((item) => [item.id, item])),
  };
  const evidenceSpans = buildEvidence(analysis);
  const decision = decide(context);
  if (decision.reasonCodes.includes("UNSUPPORTED_UNIT")) {
    decision.primaryEvidenceSpanIds = evidenceSpans
      .filter((item) => item.kind === "material" || item.kind === "process" || item.kind === "unsupported_temperature")
      .map((item) => item.id);
  }
  if (!passesPostValidation(analysis, evidenceSpans, decision)) {
    decision.status = "manual_review";
    decision.finalTemperatureC = null;
    decision.selectedCandidateEventId = null;
    decision.reasonCodes = unique([...decision.reasonCodes, "POST_VALIDATION_FAILED"]);
  }
  const record: P2Record = {
    ok: true,
    contract: "sintertrace.analysis",
    schemaVersion: "2.0.0",
    sourceSha256: sha256Utf8(text),
    analysis,
    evidenceSpans,
    decision,
  };
  return record;
}
