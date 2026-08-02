export interface TextSpan {
  start: number;
  end: number;
  quote: string;
}

export interface SentenceSegment extends TextSpan {
  id: string;
  index: number;
}

export interface ClauseSegment extends TextSpan {
  id: string;
  index: number;
  sentenceId: string;
  sentenceIndex: number;
}

export type TemperatureUnit = "C" | "K" | "F";
export type TemperatureShape =
  | "single"
  | "series"
  | "range"
  | "uncertainty"
  | "rate";

export interface TemperatureExpression {
  id: string;
  span: TextSpan;
  sentenceId: string;
  clauseId: string;
  shape: TemperatureShape;
  rawValues: number[];
  rawUnit: TemperatureUnit;
  normalizedValuesC: number[];
  conversion: "identity" | "kelvin_to_celsius" | "fahrenheit_to_celsius";
  uncertaintyRaw?: number;
  uncertaintyC?: number;
  ratePer?: "s" | "min" | "h";
  normalizedRateCPerTime?: number;
}

export type ProcessKind =
  | "sintering"
  | "pre_sintering"
  | "calcination"
  | "drying"
  | "annealing"
  | "firing"
  | "heat_treatment"
  | "measurement"
  | "unknown";

export type AssertionKind = "affirmed" | "negated" | "hypothetical" | "cited";

export interface ProcessMention {
  id: string;
  span: TextSpan;
  sentenceId: string;
  clauseId: string;
  kind: ProcessKind;
  assertion: AssertionKind;
}

export type StageKind = "final" | "intermediate" | "experimental_variant" | "unknown";

export interface StageMention {
  id: string;
  span: TextSpan;
  sentenceId: string;
  clauseId: string;
  kind: Exclude<StageKind, "unknown">;
}

export interface MaterialMention {
  id: string;
  span: TextSpan;
  sentenceId: string;
  clauseId: string;
  kind: "target";
}

export interface TargetLink {
  kind:
    | "same_clause"
    | "same_sentence"
    | "adjacent_sentence"
    | "document_context"
    | "none";
  strength: "strong" | "moderate" | "weak" | "none";
  materialMentionIds: string[];
}

export interface CandidateEvent {
  id: string;
  sentenceId: string;
  clauseId: string;
  sourceSpan: TextSpan;
  processMentionId: string | null;
  temperatureExpressionId: string;
  process: ProcessKind;
  assertion: AssertionKind;
  stage: StageKind;
  stageMentionIds: string[];
  targetLink: TargetLink;
}

export interface P1Analysis {
  targetMaterial: string;
  text: string;
  sentences: SentenceSegment[];
  clauses: ClauseSegment[];
  temperatureExpressions: TemperatureExpression[];
  processMentions: ProcessMention[];
  stageMentions: StageMention[];
  materialMentions: MaterialMention[];
  events: CandidateEvent[];
}

export type DecisionStatus = "confirmed" | "manual_review" | "not_found";
export type EvidenceStrength = "strong" | "moderate" | "weak" | "none";

export type ReasonCode =
  | "UNIQUE_EXPLICIT_SINTERING"
  | "EXPLICIT_FINAL_MARKER"
  | "TARGET_LINK_DIRECT"
  | "TARGET_LINK_CONTEXTUAL"
  | "TARGET_NOT_FOUND"
  | "TARGET_LINK_WEAK"
  | "TARGET_AMBIGUOUS"
  | "OTHER_MATERIAL_CONFLICT"
  | "COREFERENCE_UNRESOLVED"
  | "NO_SINTERING_EVENT"
  | "ONLY_CALCINATION_FOUND"
  | "ONLY_DRYING_FOUND"
  | "PROCESS_TYPE_AMBIGUOUS"
  | "NEGATED_SINTERING"
  | "HYPOTHETICAL_CONDITION"
  | "CITED_OTHER_WORK"
  | "NO_TEMPERATURE_FOUND"
  | "MULTIPLE_SINTERING_TEMPERATURES"
  | "TEMPERATURE_RANGE"
  | "TEMPERATURE_SERIES"
  | "TEMPERATURE_UNCERTAINTY"
  | "NON_ABSOLUTE_TEMPERATURE"
  | "FINAL_STAGE_UNCLEAR"
  | "CONFLICTING_EVIDENCE"
  | "UNSUPPORTED_UNIT"
  | "UNIT_CONVERSION_FAILED"
  | "POST_VALIDATION_FAILED"
  | "MISSING_TARGET"
  | "MISSING_TEXT";

export type EvidenceKind =
  | "material"
  | "process"
  | "temperature"
  | "stage"
  | "event_context"
  | "unsupported_temperature";

export interface EvidenceSpan {
  id: string;
  kind: EvidenceKind;
  sourceId: string | null;
  span: TextSpan;
  quoteSha256: string;
}

export interface MachineDecision {
  status: DecisionStatus;
  finalTemperatureC: number | null;
  selectedCandidateEventId: string | null;
  suggestedCandidateEventIds: string[];
  primaryEvidenceSpanIds: string[];
  evidenceStrength: EvidenceStrength;
  reasonCodes: ReasonCode[];
  decidedBy: "rules";
}

export interface P2Record {
  ok: true;
  contract: "sintertrace.analysis";
  schemaVersion: "2.0.0";
  sourceSha256: string;
  analysis: P1Analysis;
  evidenceSpans: EvidenceSpan[];
  decision: MachineDecision;
}

export interface P2ValidationError {
  ok: false;
  contract: "sintertrace.analysis-error";
  schemaVersion: "2.0.0";
  reasonCodes: Array<"MISSING_TARGET" | "MISSING_TEXT">;
}

export type P2Response = P2Record | P2ValidationError;

export type ReviewState = "not_required" | "queued" | "in_review" | "resolved";
export type ReviewActionKind =
  | "REQUEST_REVIEW"
  | "CLAIM"
  | "RELEASE"
  | "RESOLVE_ACCEPT_CANDIDATE"
  | "RESOLVE_MANUAL_TEMPERATURE"
  | "RESOLVE_NOT_FOUND"
  | "REOPEN";

export interface ReviewHistoryEntry {
  sequence: number;
  action: ReviewActionKind;
  from: ReviewState;
  to: ReviewState;
  at: string;
  reviewer: string;
  note: string | null;
}

interface ReviewResolutionBase {
  reviewer: string;
  resolvedAt: string;
  note: string;
}

export interface CandidateResolution extends ReviewResolutionBase {
  kind: "accepted_candidate";
  status: "confirmed";
  finalTemperatureC: number;
  candidateEventId: string;
  evidenceSpanIds: string[];
}

export interface ManualTemperatureResolution extends ReviewResolutionBase {
  kind: "manual_temperature";
  status: "confirmed";
  finalTemperatureC: number;
  candidateEventId: null;
  evidenceSpanIds: string[];
  manualEvidenceSpans: EvidenceSpan[];
}

export interface NotFoundResolution extends ReviewResolutionBase {
  kind: "not_found";
  status: "not_found";
  finalTemperatureC: null;
  candidateEventId: null;
  evidenceSpanIds: string[];
}

export type ReviewResolution =
  | CandidateResolution
  | ManualTemperatureResolution
  | NotFoundResolution;

export interface ReviewRecord {
  state: ReviewState;
  assignee: string | null;
  resolution: ReviewResolution | null;
  history: ReviewHistoryEntry[];
}

export interface ExtractionRecordV2 {
  id: string;
  machine: P2Record;
  review: ReviewRecord;
  extensions: Record<string, unknown>;
}

export interface ExtractionExportV2 {
  contract: "sintertrace.extraction";
  schemaVersion: "2.0.0";
  exportedAt: string;
  records: ExtractionRecordV2[];
  extensions: Record<string, unknown>;
}

export interface EffectiveDecision {
  source: "machine" | "human";
  status: DecisionStatus;
  finalTemperatureC: number | null;
  candidateEventId: string | null;
  evidenceSpanIds: string[];
}

export interface LegacyV1Projection {
  id: string;
  material: string;
  temperatureC: number | null;
  status: "confirmed" | "manual_review";
  evidence: string | null;
  reasonCodes: string[];
  migration: {
    sourceSchemaVersion: "2.0.0";
    lossy: true;
    notes: string[];
  };
}
