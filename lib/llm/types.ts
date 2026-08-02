import type { DecisionStatus, EvidenceKind } from "../domain.ts";

export type LlmAnalysisStatus = "succeeded" | "invalid_output" | "analysis_unavailable";

export interface LlmEvidenceItem {
  kind: EvidenceKind;
  quote: string;
}

export interface LlmCandidateEvent {
  id: string;
  process: string;
  triggerQuote: string;
  contextQuote: string;
  temperatureQuotes: string[];
  materialQuotes: string[];
}

export interface LlmAnalysisTrace {
  contract: "sintertrace.llm-analysis-trace";
  schemaVersion: "1.0.0";
  analysisStatus: LlmAnalysisStatus;
  provider: string;
  model: string;
  promptVersion: "event-graph-enumeration-v3.2";
  proposalSchemaVersion: "3.0.0";
  validatorVersion: "3.4.0";
  decisionStatus: DecisionStatus | null;
  finalTemperatureC: number | null;
  selectedEventId: string | null;
  candidateEventIds: string[];
  reasonCodes: string[];
  evidence: LlmEvidenceItem[];
  candidateEvents: LlmCandidateEvent[];
  proposal: unknown | null;
  diagnostics: string[];
  failureCodes: string[];
  attempts: number;
  latencyMs: number;
  completedAt: string;
}

export interface AnalyzeApiResponse {
  status: LlmAnalysisStatus;
  record: import("../domain.ts").ExtractionRecordV2;
  trace: LlmAnalysisTrace;
}
