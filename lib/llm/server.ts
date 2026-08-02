import { applyReviewAction } from "../review.ts";
import { createExtractionRecord } from "../contract.ts";
import type { ExtractionRecordV2 } from "../domain.ts";
import { assessEventGraphProposalV34 } from "./validator/evidence-validator.ts";
import { buildLlmRequest, parseLlmToolResponse } from "./contract.ts";
import type { AnalyzeApiResponse, LlmAnalysisTrace, LlmCandidateEvent, LlmEvidenceItem } from "./types.ts";

type RuntimeEnv = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  provider?: string;
};

const TIMEOUT_MS = 60_000;

function runtimeEnv(): Required<RuntimeEnv> | null {
  const hosted = globalThis.__SINTERTRACE_LLM_ENV__;
  const apiKey = hosted?.apiKey ?? process.env.SINTERTRACE_LLM_API_KEY ?? process.env.DASHSCOPE_API_KEY;
  const baseUrl = (hosted?.baseUrl ?? process.env.SINTERTRACE_LLM_BASE_URL ?? process.env.DASHSCOPE_BASE_URL)?.replace(/\/+$/, "");
  if (!apiKey || !baseUrl) return null;
  return {
    apiKey,
    baseUrl,
    model: hosted?.model ?? process.env.SINTERTRACE_LLM_MODEL ?? "qwen3.7-plus-2026-05-26",
    provider: hosted?.provider ?? process.env.SINTERTRACE_LLM_PROVIDER ?? "openai-compatible",
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function collectPresentation(proposal: unknown, selectedIds: string[]): { evidence: LlmEvidenceItem[]; events: LlmCandidateEvent[] } {
  const root = isObject(proposal) ? proposal : {};
  const temperatures = new Map<string, string>();
  for (const item of Array.isArray(root.temperatureMentions) ? root.temperatureMentions : []) {
    if (isObject(item) && typeof item.id === "string" && typeof item.evidenceQuote === "string") temperatures.set(item.id, item.evidenceQuote);
  }
  const materials = new Map<string, string[]>();
  for (const item of Array.isArray(root.materialEntities) ? root.materialEntities : []) {
    if (isObject(item) && typeof item.id === "string") materials.set(item.id, Array.isArray(item.evidenceQuotes) ? item.evidenceQuotes.filter((q): q is string => typeof q === "string") : []);
  }
  const events: LlmCandidateEvent[] = [];
  const evidence: LlmEvidenceItem[] = [];
  for (const raw of Array.isArray(root.events) ? root.events : []) {
    if (!isObject(raw) || typeof raw.id !== "string") continue;
    const temperatureQuotes = (Array.isArray(raw.temperatureLinks) ? raw.temperatureLinks : []).flatMap((link) => isObject(link) && typeof link.temperatureMentionId === "string" && temperatures.has(link.temperatureMentionId) ? [temperatures.get(link.temperatureMentionId)!] : []);
    const materialQuotes = ([...(Array.isArray(raw.inputMaterials) ? raw.inputMaterials : []), ...(Array.isArray(raw.outputMaterials) ? raw.outputMaterials : [])]).flatMap((link) => isObject(link) && typeof link.materialId === "string" ? materials.get(link.materialId) ?? [] : []);
    const event = {
      id: raw.id,
      process: String(raw.canonicalProcessType ?? "unclear"),
      triggerQuote: String(raw.triggerQuote ?? ""),
      contextQuote: String(raw.contextQuote ?? ""),
      temperatureQuotes: [...new Set(temperatureQuotes)],
      materialQuotes: [...new Set(materialQuotes)],
    };
    events.push(event);
    if (selectedIds.includes(event.id) || selectedIds.length === 0) {
      for (const quote of event.materialQuotes) evidence.push({ kind: "material", quote });
      if (event.triggerQuote) evidence.push({ kind: "process", quote: event.triggerQuote });
      for (const quote of event.temperatureQuotes) evidence.push({ kind: "temperature", quote });
    }
  }
  const unique = new Map<string, LlmEvidenceItem>();
  for (const item of evidence) unique.set(`${item.kind}:${item.quote}`, item);
  return { evidence: [...unique.values()], events };
}

function failureTrace(status: "invalid_output" | "analysis_unavailable", env: RuntimeEnv | null, failureCodes: string[], attempts: number, latencyMs: number, proposal: unknown = null): LlmAnalysisTrace {
  return {
    contract: "sintertrace.llm-analysis-trace", schemaVersion: "1.0.0", analysisStatus: status,
    provider: env?.provider ?? "unconfigured", model: env?.model ?? "unconfigured",
    promptVersion: "event-graph-enumeration-v3.2", proposalSchemaVersion: "3.0.0", validatorVersion: "3.4.0",
    decisionStatus: null, finalTemperatureC: null, selectedEventId: null, candidateEventIds: [], reasonCodes: [], evidence: [], candidateEvents: [], proposal,
    diagnostics: [], failureCodes, attempts, latencyMs, completedAt: new Date().toISOString(),
  };
}

async function requestModel(env: Required<RuntimeEnv>, targetMaterial: string, text: string) {
  const body = buildLlmRequest(env.model, targetMaterial, text);
  let lastFailure = "NETWORK_ERROR";
  const started = performance.now();
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(`${env.baseUrl}/chat/completions`, {
        method: "POST", headers: { authorization: `Bearer ${env.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body), signal: controller.signal,
      });
      if (!response.ok) {
        lastFailure = `HTTP_${response.status}`;
        if (attempt === 1 && (response.status === 429 || response.status >= 500)) continue;
        return { ok: false as const, attempts: attempt, latencyMs: Math.round(performance.now() - started), failureCodes: [lastFailure] };
      }
      const payload = await response.json();
      return { ok: true as const, attempts: attempt, latencyMs: Math.round(performance.now() - started), payload };
    } catch (cause) {
      lastFailure = cause instanceof Error && cause.name === "AbortError" ? "TIMEOUT" : "NETWORK_ERROR";
      if (attempt === 2) return { ok: false as const, attempts: attempt, latencyMs: Math.round(performance.now() - started), failureCodes: [lastFailure] };
    } finally { clearTimeout(timer); }
  }
  return { ok: false as const, attempts: 2, latencyMs: Math.round(performance.now() - started), failureCodes: [lastFailure] };
}

export async function analyzeWithLlm(id: string, targetMaterial: string, text: string): Promise<AnalyzeApiResponse> {
  const base = createExtractionRecord(id, targetMaterial, text);
  if (!("machine" in base)) throw new Error("目标材料和文献片段均为必填项。");
  const env = runtimeEnv();
  if (!env) {
    const trace = failureTrace("analysis_unavailable", null, ["LLM_RUNTIME_NOT_CONFIGURED"], 0, 0);
    return { status: trace.analysisStatus, record: { ...base, extensions: { llmAnalysisTrace: trace } }, trace };
  }
  const result = await requestModel(env, targetMaterial, text);
  if (!result.ok) {
    const trace = failureTrace("analysis_unavailable", env, result.failureCodes, result.attempts, result.latencyMs);
    return { status: trace.analysisStatus, record: { ...base, extensions: { llmAnalysisTrace: trace } }, trace };
  }
  const parsed = parseLlmToolResponse(result.payload);
  if (parsed.status !== "accepted") {
    const trace = failureTrace("invalid_output", env, parsed.failureCodes, result.attempts, result.latencyMs, parsed.proposal);
    return { status: trace.analysisStatus, record: { ...base, extensions: { llmAnalysisTrace: trace } }, trace };
  }
  const assessment = assessEventGraphProposalV34(targetMaterial, text, parsed.proposal);
  if (assessment.status === "invalid_output") {
    const trace = failureTrace("invalid_output", env, assessment.finality.reasonCodes, result.attempts, result.latencyMs, parsed.proposal);
    trace.diagnostics = assessment.diagnostics;
    return { status: trace.analysisStatus, record: { ...base, extensions: { llmAnalysisTrace: trace } }, trace };
  }
  const presentation = collectPresentation(parsed.proposal, assessment.finality.candidateEventIds);
  const trace: LlmAnalysisTrace = {
    contract: "sintertrace.llm-analysis-trace", schemaVersion: "1.0.0", analysisStatus: "succeeded",
    provider: env.provider, model: env.model, promptVersion: "event-graph-enumeration-v3.2", proposalSchemaVersion: "3.0.0", validatorVersion: "3.4.0",
    decisionStatus: assessment.status, finalTemperatureC: assessment.finality.finalTemperatureC,
    selectedEventId: assessment.finality.selectedEventId, candidateEventIds: assessment.finality.candidateEventIds,
    reasonCodes: assessment.finality.reasonCodes, evidence: presentation.evidence, candidateEvents: presentation.events,
    proposal: parsed.proposal, diagnostics: assessment.diagnostics, failureCodes: [], attempts: result.attempts,
    latencyMs: result.latencyMs, completedAt: new Date().toISOString(),
  };
  let record: ExtractionRecordV2 = { ...base, extensions: { llmAnalysisTrace: trace } };
  if (trace.decisionStatus === "manual_review" && record.review.state === "not_required") {
    record = applyReviewAction(record, { type: "REQUEST_REVIEW", reviewer: "validator-v3.4", at: trace.completedAt, note: "LLM 候选未通过全部确定性证据条件，转入人工复核。" });
  }
  return { status: "succeeded", record, trace };
}

declare global {
  var __SINTERTRACE_LLM_ENV__: RuntimeEnv | undefined;
}
