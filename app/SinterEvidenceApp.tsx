"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { createExtractionRecord, createV2Export, parseV2Export, serializeV2Export } from "../lib/contract";
import type { DecisionStatus, EvidenceKind, ExtractionRecordV2, ProcessKind, TemperatureExpression, TextSpan } from "../lib/domain";
import { sha256Utf8 } from "../lib/evidence";
import { isLocallySaved, LOCAL_CASE_STORE_KEY, markLocallySaved, parseLocalCaseStore, serializeLocalCaseStore } from "../lib/local-case-store";
import { applyReviewAction, effectiveDecision } from "../lib/review";
import {
  DEMO_REVIEWER,
  isSharedCase,
  prepareReopenedSharedCase,
  sharedCaseMetadata,
} from "../lib/shared-case";
import { sampleCases as bundledCases } from "./sampleCases";
import { officialLlmTraces, type OfficialLlmTrace } from "./officialSixLlm";
import type { AnalyzeApiResponse, LlmAnalysisTrace } from "../lib/llm/types";

const PROCESS_LABELS: Record<ProcessKind, string> = {
  sintering: "烧结", pre_sintering: "预烧", calcination: "煅烧", drying: "干燥", annealing: "退火",
  firing: "烧成 / firing", heat_treatment: "热处理 / 升温", measurement: "测量 / 测试", unknown: "工艺未识别",
};
const SHAPE_LABELS: Record<TemperatureExpression["shape"], string> = {
  single: "单值", series: "序列", range: "范围", uncertainty: "不确定度", rate: "升温速率",
};
const STATUS_LABELS: Record<DecisionStatus, string> = {
  confirmed: "已自动确认", manual_review: "需人工复核", not_found: "未发现结果",
};
const EVIDENCE_LABELS: Partial<Record<EvidenceKind, string>> = {
  material: "材料", process: "工艺", temperature: "温度", stage: "阶段",
};
const EDITABLE_EVIDENCE_KINDS = ["material", "process", "temperature", "stage"] as const;
type EditableEvidenceKind = typeof EDITABLE_EVIDENCE_KINDS[number];
type HumanEvidenceAnnotation = {
  id: string;
  kind: EditableEvidenceKind;
  span: TextSpan;
  quoteSha256: string;
  reviewer: string;
  at: string;
};

function buildBundledRecords(): ExtractionRecordV2[] {
  return bundledCases.map((item) => {
    const record = createExtractionRecord(item.id, item.target_material, item.text);
    if (!("machine" in record)) throw new Error(`${item.id}: invalid bundled case`);
    const trace = officialLlmTraces[item.id];
    const traced = { ...record, extensions: { source: item.source ?? null, officialLlmTrace: trace } };
    if (trace.status === "manual_review" && traced.review.state === "not_required") {
      return applyReviewAction(traced, {
        type: "REQUEST_REVIEW", reviewer: "qwen-v3.4-gate", at: "2026-08-02T00:00:00.000Z",
        note: "LLM candidate requires human review after deterministic evidence validation.",
      });
    }
    return traced;
  });
}

function officialLlmTrace(record: ExtractionRecordV2): OfficialLlmTrace | null {
  const value = record.extensions.officialLlmTrace;
  if (!value || typeof value !== "object") return null;
  const trace = value as Partial<OfficialLlmTrace>;
  return typeof trace.caseId === "string" && typeof trace.model === "string" && typeof trace.validatorVersion === "string"
    && ["confirmed", "manual_review", "not_found"].includes(String(trace.status)) ? trace as OfficialLlmTrace : null;
}

function llmAnalysisTrace(record: ExtractionRecordV2): LlmAnalysisTrace | null {
  const value = record.extensions.llmAnalysisTrace;
  if (!value || typeof value !== "object") return null;
  const trace = value as Partial<LlmAnalysisTrace>;
  return trace.contract === "sintertrace.llm-analysis-trace" && trace.schemaVersion === "1.0.0"
    && ["succeeded", "invalid_output", "analysis_unavailable"].includes(String(trace.analysisStatus))
    ? trace as LlmAnalysisTrace : null;
}

function semanticTrace(record: ExtractionRecordV2) {
  const live = llmAnalysisTrace(record);
  if (live) return { ...live, explanation: undefined as string | undefined };
  const official = officialLlmTrace(record);
  if (!official) return null;
  return {
    analysisStatus: "succeeded" as const,
    decisionStatus: official.status,
    finalTemperatureC: official.finalTemperatureC,
    reasonCodes: official.reasonCodes,
    evidence: official.evidence,
    candidateEvents: [],
    validatorVersion: official.validatorVersion,
    model: official.model,
    provider: "DashScope",
    failureCodes: [] as string[],
  };
}

function displayDecision(record: ExtractionRecordV2) {
  const human = effectiveDecision(record);
  if (human.source === "human") return { ...human, source: "human" as const };
  const trace = semanticTrace(record);
  if (trace?.analysisStatus === "succeeded" && trace.decisionStatus) return { source: "llm" as const, status: trace.decisionStatus, finalTemperatureC: trace.finalTemperatureC, candidateEventId: null, evidenceSpanIds: [] as string[] };
  if (trace) return { source: "degraded" as const, status: "manual_review" as const, finalTemperatureC: null, candidateEventId: null, evidenceSpanIds: [] as string[] };
  return { ...human, source: "rules" as const };
}

function temperatureLabel(value: number | null): string {
  if (value === null) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function statusLabel(record: ExtractionRecordV2): string {
  const decision = displayDecision(record);
  if (decision.source === "degraded") return "分析未完成";
  if (decision.source === "human" && decision.status === "confirmed") return "人工确认";
  if (decision.source === "human" && decision.status === "not_found") return "人工判定无结果";
  return STATUS_LABELS[decision.status];
}

function decisionSummary(record: ExtractionRecordV2): string {
  const decision = displayDecision(record);
  if (decision.source === "human") return record.review.resolution?.note ?? "人工复核已完成。";
  const trace = semanticTrace(record);
  if (trace?.explanation) return trace.explanation;
  if (decision.source === "degraded") return trace?.analysisStatus === "invalid_output" ? "模型返回未通过结构与语义契约校验；本次没有形成业务结论，仅显示规则候选供检查。" : "模型分析未完成；本次没有形成“未发现”结论，仅显示能力有限的规则候选。";
  if (decision.source === "llm" && decision.status === "confirmed") return "LLM 提出了材料—烧结—温度关系，确定性校验器确认所有关键字段均有本次原文证据。";
  if (decision.source === "llm" && decision.status === "not_found") return "LLM 完成全文事件枚举；确定性校验器确认没有可成立的目标材料烧结温度关系。";
  if (decision.source === "llm") return "LLM 已提出事件候选，但证据尚不足以自动确认；这不代表模型调用失败。";
  if (decision.status === "confirmed") return "材料、烧结工艺、单值温度与最终阶段证据一致，满足自动确认条件。";
  if (decision.status === "not_found") return "没有发现可支持最终烧结温度的肯定证据；系统不会用干扰数字补齐结果。";
  return "存在可检查的候选，但材料、工艺、温度形态或最终阶段仍有条件未解决。";
}

function evidenceClass(kind: EvidenceKind): string {
  return `evidence-${kind.replace("_", "-")}`;
}

function humanEvidenceAnnotations(record: ExtractionRecordV2): HumanEvidenceAnnotation[] {
  const value = record.extensions.humanEvidenceAnnotations;
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is HumanEvidenceAnnotation => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Partial<HumanEvidenceAnnotation>;
    return typeof candidate.id === "string"
      && EDITABLE_EVIDENCE_KINDS.includes(candidate.kind as EditableEvidenceKind)
      && typeof candidate.span?.start === "number"
      && typeof candidate.span?.end === "number"
      && typeof candidate.span?.quote === "string";
  });
}

function HighlightedSource({ record, interactive, onSelection }: {
  record: ExtractionRecordV2;
  interactive?: boolean;
  onSelection?: (span: TextSpan) => void;
}) {
  const sourceRef = useRef<HTMLQuoteElement>(null);
  const priority: Record<EvidenceKind, number> = { temperature: 0, material: 1, process: 2, stage: 3, unsupported_temperature: 4, event_context: 5 };
  const humanSpans = humanEvidenceAnnotations(record).map((item) => ({ ...item, sourceId: null, human: true, qwen: false }));
  const qwenSpans = (semanticTrace(record)?.evidence ?? []).flatMap((item, index) => {
    const start = record.machine.analysis.text.indexOf(item.quote);
    return start < 0 ? [] : [{ id: `qwen_${index}`, kind: item.kind, sourceId: null, span: { start, end: start + item.quote.length, quote: item.quote }, quoteSha256: sha256Utf8(item.quote), human: false, qwen: true }];
  });
  const spans = [...humanSpans, ...qwenSpans, ...record.machine.evidenceSpans.map((item) => ({ ...item, human: false, qwen: false }))]
    .filter((item) => item.kind !== "event_context")
    .sort((left, right) => left.span.start - right.span.start || Number(right.human) - Number(left.human) || Number(right.qwen) - Number(left.qwen) || priority[left.kind] - priority[right.kind])
    .filter((item, index, all) => !all.slice(0, index).some((previous) => item.span.start < previous.span.end && item.span.end > previous.span.start));
  const content: React.ReactNode[] = [];
  let cursor = 0;
  for (const evidence of spans) {
    if (evidence.span.start > cursor) content.push(<span key={`text-${cursor}`}>{record.machine.analysis.text.slice(cursor, evidence.span.start)}</span>);
    content.push(<mark className={`${evidenceClass(evidence.kind)}${evidence.human ? " human-evidence" : evidence.qwen ? " qwen-evidence" : ""}`} key={evidence.id} title={`${EVIDENCE_LABELS[evidence.kind] ?? "证据"}${evidence.human ? " · 人工修正" : evidence.qwen ? " · LLM 提议并经程序定位" : " · 规则降级原判"}`}>{evidence.span.quote}</mark>);
    cursor = evidence.span.end;
  }
  if (cursor < record.machine.analysis.text.length) content.push(<span key={`text-${cursor}`}>{record.machine.analysis.text.slice(cursor)}</span>);
  const captureSelection = () => {
    if (!interactive || !onSelection || !sourceRef.current) return;
    const selection = window.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!sourceRef.current.contains(range.commonAncestorContainer)) return;
    const before = document.createRange();
    before.selectNodeContents(sourceRef.current);
    before.setEnd(range.startContainer, range.startOffset);
    let start = before.toString().length;
    let end = start + range.toString().length;
    while (start < end && /\s/.test(record.machine.analysis.text[start])) start += 1;
    while (end > start && /\s/.test(record.machine.analysis.text[end - 1])) end -= 1;
    if (end > start) onSelection({ start, end, quote: record.machine.analysis.text.slice(start, end) });
  };
  return <blockquote ref={sourceRef} className={interactive ? "evidence-selectable" : ""} onMouseUp={captureSelection}>{content}</blockquote>;
}

function eventValue(expression: TemperatureExpression): string {
  if (expression.shape === "rate") return `${expression.normalizedRateCPerTime ?? "—"} °C/${expression.ratePer ?? "?"}`;
  if (expression.normalizedValuesC.length === 1) return `${temperatureLabel(expression.normalizedValuesC[0])} °C`;
  return expression.normalizedValuesC.map((value) => temperatureLabel(value)).join(" / ") + " °C";
}

export function SinterEvidenceApp() {
  const initialRecords = useMemo(() => buildBundledRecords(), []);
  const [records, setRecords] = useState<ExtractionRecordV2[]>(initialRecords);
  const [active, setActive] = useState<ExtractionRecordV2>(initialRecords[0]);
  const [hasActive, setHasActive] = useState(false);
  const [material, setMaterial] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyQuery, setHistoryQuery] = useState("");
  const [selectedAuditSequence, setSelectedAuditSequence] = useState<number | null>(null);
  const [showReopenConfirm, setShowReopenConfirm] = useState(false);
  const [showTransferHelp, setShowTransferHelp] = useState(false);
  const [reopenAcknowledged, setReopenAcknowledged] = useState(false);
  const [manualTemperature, setManualTemperature] = useState("");
  const [manualEvidenceId, setManualEvidenceId] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [sharedLibraryState, setSharedLibraryState] = useState<"loading" | "ready" | "unavailable">("loading");
  const [sharing, setSharing] = useState(false);
  const [clipboardReading, setClipboardReading] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [selectedEvidenceSpan, setSelectedEvidenceSpan] = useState<TextSpan | null>(null);

  const effective = displayDecision(active);
  const temperatureById = useMemo(() => new Map(active.machine.analysis.temperatureExpressions.map((item) => [item.id, item])), [active]);
  const counts = useMemo(() => {
    const result = { confirmed: 0, manual_review: 0, not_found: 0 };
    for (const record of records) result[displayDecision(record).status] += 1;
    return result;
  }, [records]);
  const filteredRecords = useMemo(() => {
    const query = historyQuery.trim().toLowerCase();
    return query ? records.filter((record) => record.id.toLowerCase().includes(query) || record.machine.analysis.targetMaterial.toLowerCase().includes(query)) : records;
  }, [historyQuery, records]);
  const selectedAudit = selectedAuditSequence === null ? null : active.review.history.find((item) => item.sequence === selectedAuditSequence) ?? null;
  useEffect(() => {
    let cancelled = false;
    try {
      const raw = window.localStorage.getItem(LOCAL_CASE_STORE_KEY);
      if (!raw) return;
      const savedRecords = parseLocalCaseStore(raw);
      if (!savedRecords.length) return;
      const savedById = new Map(savedRecords.map((record) => [record.id, record]));
      queueMicrotask(() => {
        if (cancelled) return;
        setRecords((current) => [
          ...current.map((record) => savedById.get(record.id) ?? record),
          ...savedRecords.filter((record) => !current.some((existing) => existing.id === record.id)),
        ]);
        setNotice(`已从本浏览器恢复 ${savedRecords.length} 条已保存案例。`);
      });
    } catch {
      queueMicrotask(() => {
        if (!cancelled) setError("本地案例库无法验证，已停止恢复；当前示例和导入功能不受影响。");
      });
    }
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/cases", { headers: { accept: "application/json" } })
      .then(async (response) => {
        if (!response.ok) throw new Error("shared library unavailable");
        const payload = await response.json() as { records?: unknown[] };
        const exportedAt = new Date().toISOString();
        const parsed = parseV2Export(JSON.stringify({
          contract: "sintertrace.extraction",
          schemaVersion: "2.0.0",
          exportedAt,
          records: payload.records ?? [],
          extensions: {},
        }));
        if (cancelled) return;
        setRecords((current) => {
          const sharedById = new Map(parsed.records.map((record) => [record.id, record]));
          return [
            ...current.map((record) => sharedById.get(record.id) ?? record),
            ...parsed.records.filter((record) => !current.some((existing) => existing.id === record.id)),
          ];
        });
        setSharedLibraryState("ready");
      })
      .catch(() => {
        if (!cancelled) setSharedLibraryState("unavailable");
      });
    return () => { cancelled = true; };
  }, []);

  const persistLocalCases = (nextRecords: ExtractionRecordV2[], savedAt: string) => {
    try {
      window.localStorage.setItem(LOCAL_CASE_STORE_KEY, serializeLocalCaseStore(nextRecords, savedAt));
      return true;
    } catch {
      setError("案例无法保存到本浏览器；请改用“导出分析记录”保留结果。");
      return false;
    }
  };

  const chooseRecord = (record: ExtractionRecordV2) => {
    setHasActive(true);
    setActive(record); setMaterial(record.machine.analysis.targetMaterial); setText(record.machine.analysis.text);
    setManualEvidenceId(""); setManualTemperature(""); setReviewNote(""); setReviewError(null);
    setSelectedAuditSequence(null); setError(null); setNotice(null);
  };
  const newTask = () => {
    setHasActive(false); setMaterial(""); setText(""); setSelectedEvidenceSpan(null);
    setManualEvidenceId(""); setManualTemperature(""); setReviewNote(""); setReviewError(null);
    setSelectedAuditSequence(null); setError(null); setNotice(null);
  };
  const pasteFromClipboard = async () => {
    setClipboardReading(true); setError(null);
    try {
      const pasted = await navigator.clipboard.readText();
      if (!pasted.trim()) throw new Error("剪贴板中没有可粘贴的文本。");
      setText(pasted); setNotice("已从剪贴板粘贴文献片段；填写目标材料后即可分析。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "浏览器未允许读取剪贴板；请在输入框中按 Ctrl+V。");
    } finally {
      setClipboardReading(false);
    }
  };
  const replaceRecord = (next: ExtractionRecordV2) => {
    const nextRecords = records.map((record) => record.id === next.id ? next : record);
    setActive(next);
    setRecords(nextRecords);
    if (isLocallySaved(next)) persistLocalCases(nextRecords, new Date().toISOString());
  };
  const analyze = async () => {
    if (!material.trim()) { setError("请填写目标材料。"); return; }
    if (!text.trim()) { setError("请粘贴英文文献片段。"); return; }
    setAnalyzing(true); setError(null); setNotice("正在进行 LLM 语义抽取与确定性证据校验…");
    try {
      const response = await fetch("/api/analyze", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ id: "workspace", targetMaterial: material, text }),
      });
      const payload = await response.json() as AnalyzeApiResponse & { error?: string };
      if (!response.ok || !payload.record) throw new Error(payload.error ?? "分析请求未完成。");
      chooseRecord(payload.record);
      setNotice(payload.status === "succeeded"
        ? `混合分析完成：LLM 提出候选，V${payload.trace.validatorVersion} 校验器完成路由。`
        : payload.status === "invalid_output"
          ? "模型输出未通过契约校验；已明确标为分析未完成，并保留规则候选供人工检查。"
          : "LLM 服务本次不可用；已明确标为分析未完成，并保留规则候选供人工检查。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "分析请求未完成。");
    } finally { setAnalyzing(false); }
  };
  const saveActiveCase = () => {
    const savedAt = new Date().toISOString();
    const needsNewId = active.id === "workspace";
    const id = needsNewId ? `case-${savedAt.replace(/[-:.TZ]/g, "").slice(0, 14)}` : active.id;
    const saved = markLocallySaved({ ...active, id }, savedAt);
    const nextRecords = records.some((record) => record.id === id)
      ? records.map((record) => record.id === id ? saved : record)
      : [...records, saved];
    if (!persistLocalCases(nextRecords, savedAt)) return;
    setRecords(nextRecords); setActive(saved);
    setNotice(`已保存到本浏览器的案例库：${saved.id}`);
  };
  const syncSharedCase = async (record: ExtractionRecordV2, successMessage?: string) => {
    setSharing(true);
    try {
      const response = await fetch("/api/cases", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ record }),
      });
      const payload = await response.json() as { record?: unknown; error?: string };
      if (!response.ok || !payload.record) throw new Error(payload.error ?? "共享案例库写入失败。");
      const exportedAt = new Date().toISOString();
      const parsed = parseV2Export(JSON.stringify({
        contract: "sintertrace.extraction",
        schemaVersion: "2.0.0",
        exportedAt,
        records: [payload.record],
        extensions: {},
      }));
      replaceRecord(parsed.records[0]);
      setSharedLibraryState("ready");
      if (successMessage) setNotice(successMessage);
    } catch (cause) {
      setSharedLibraryState("unavailable");
      setError(cause instanceof Error ? cause.message : "共享案例库暂不可用；本地案例没有受到影响。");
    } finally {
      setSharing(false);
    }
  };
  const shareActiveCase = () => void syncSharedCase(active, "已由 Demo Reviewer 加入共享高质量案例库。");
  const loadJson = async (file: File) => {
    try {
      const raw = await file.text(); const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && "contract" in parsed) {
        const imported = parseV2Export(raw); if (!imported.records.length) throw new Error("V2 文件中没有记录。");
        setRecords(imported.records); chooseRecord(imported.records[0]); setNotice(`已验证并导入 ${imported.records.length} 条 V2 记录。`); return;
      }
      const incoming = parsed && typeof parsed === "object" && "cases" in parsed ? (parsed as { cases: unknown }).cases : parsed;
      if (!Array.isArray(incoming) || !incoming.length) throw new Error("测试 JSON 中没有 cases。");
      const imported = incoming.map((value, index) => {
        if (!value || typeof value !== "object") throw new Error(`第 ${index + 1} 条不是对象。`);
        const item = value as { id?: unknown; target_material?: unknown; text?: unknown };
        if (typeof item.id !== "string" || typeof item.target_material !== "string" || typeof item.text !== "string") throw new Error(`第 ${index + 1} 条缺少 id、target_material 或 text。`);
        const record = createExtractionRecord(item.id, item.target_material, item.text);
        if (!("machine" in record)) throw new Error(`${item.id}: 输入为空。`); return record;
      });
      setRecords(imported); chooseRecord(imported[0]); setNotice(`已分析并导入 ${imported.length} 条测试记录。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "无法读取该 JSON 文件。"); setNotice(null); }
  };
  const exportResults = () => {
    try {
      const blob = new Blob([serializeV2Export(createV2Export(records, new Date().toISOString()))], { type: "application/json;charset=utf-8" });
      const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "sintertrace-v2-results.json"; link.click(); URL.revokeObjectURL(link.href);
      setNotice(`已导出 ${records.length} 条可无损导回的分析记录（数据格式 2.0）。`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "导出失败。"); }
  };
  const importP06Example = () => {
    try {
      const source = initialRecords.find((record) => record.id === "p06");
      if (!source) throw new Error("内置 p06 示例不存在。");
      const serialized = serializeV2Export(createV2Export([source], new Date().toISOString()));
      const imported = parseV2Export(serialized).records[0];
      if (!imported) throw new Error("p06 示例未能通过记录校验。");
      setRecords((current) => current.some((record) => record.id === imported.id)
        ? current.map((record) => record.id === imported.id ? imported : record)
        : [...current, imported]);
      chooseRecord(imported);
      setShowTransferHelp(false);
      setNotice("已按正式 V2 数据契约导入 p06：LLM 候选、校验结果、证据与审计信息均已恢复。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法导入 p06 示例。");
    }
  };
  const reviewAction = (type: "REQUEST_REVIEW" | "CLAIM" | "RELEASE") => replaceRecord(applyReviewAction(active, { type, reviewer: DEMO_REVIEWER.id, at: new Date().toISOString(), note: type === "REQUEST_REVIEW" ? "User requested review." : type === "RELEASE" ? "Review paused." : undefined }));
  const requireReviewNote = () => { const note = reviewNote.trim(); if (!note) { setReviewError("请填写复核说明，记录本次人工结论的依据。"); return null; } return note; };
  const finishReview = (next: ExtractionRecordV2) => { replaceRecord(next); setReviewNote(""); setManualTemperature(""); setManualEvidenceId(""); setReviewError(null); };
  const resolveNotFound = () => { const note = requireReviewNote(); if (note) finishReview(applyReviewAction(active, { type: "RESOLVE_NOT_FOUND", reviewer: DEMO_REVIEWER.id, at: new Date().toISOString(), note })); };
  const acceptCandidate = (candidateEventId: string) => { const note = requireReviewNote(); if (note) finishReview(applyReviewAction(active, { type: "RESOLVE_ACCEPT_CANDIDATE", candidateEventId, reviewer: DEMO_REVIEWER.id, at: new Date().toISOString(), note })); };
  const resolveManual = () => {
    const note = requireReviewNote(); if (!note) return;
    const expression = active.machine.analysis.temperatureExpressions.find((item) => item.id === manualEvidenceId); const value = Number(manualTemperature);
    if (!manualTemperature.trim() || !expression || !Number.isFinite(value)) { setReviewError("请选择温度证据并填写有效的摄氏温度。"); return; }
    if (!expression.normalizedValuesC.some((candidate) => Math.abs(candidate - value) < 0.005)) { setReviewError("人工温度必须与所选证据中的明确温度值一致。"); return; }
    finishReview(applyReviewAction(active, { type: "RESOLVE_MANUAL_TEMPERATURE", finalTemperatureC: value, evidenceSpan: expression.span, reviewer: DEMO_REVIEWER.id, at: new Date().toISOString(), note }));
  };
  const reopenReview = () => {
    const at = new Date().toISOString();
    const reopened = applyReviewAction(active, { type: "REOPEN", reviewer: DEMO_REVIEWER.id, at, note: "撤回最近人工结论，重新进入复核队列。" });
    const next = isSharedCase(active) ? prepareReopenedSharedCase(reopened, at) : reopened;
    replaceRecord(next);
    if (isSharedCase(next)) void syncSharedCase(next);
    setShowReopenConfirm(false); setNotice("已撤回最近人工结论；机器原判和全部历史均已保留。");
  };
  const openReopenConfirm = () => { setReopenAcknowledged(false); setShowReopenConfirm(true); };
  const addHumanEvidence = (kind: EditableEvidenceKind) => {
    if (!selectedEvidenceSpan) { setError("请先在原文中拖选需要标注的文字范围。"); return; }
    const annotations = humanEvidenceAnnotations(active);
    const fingerprint = sha256Utf8(selectedEvidenceSpan.quote);
    const annotation: HumanEvidenceAnnotation = {
      id: `human_${kind}_${active.review.history.length}_${annotations.length}_${fingerprint.slice(0, 8)}`,
      kind,
      span: selectedEvidenceSpan,
      quoteSha256: fingerprint,
      reviewer: DEMO_REVIEWER.id,
      at: new Date().toISOString(),
    };
    replaceRecord({ ...active, extensions: { ...active.extensions, humanEvidenceAnnotations: [...annotations, annotation] } });
    setSelectedEvidenceSpan(null); setNotice(`已添加人工${EVIDENCE_LABELS[kind]}证据；机器原始范围仍永久保留。`);
    window.getSelection()?.removeAllRanges();
  };
  const removeHumanEvidence = (id: string) => {
    replaceRecord({ ...active, extensions: { ...active.extensions, humanEvidenceAnnotations: humanEvidenceAnnotations(active).filter((item) => item.id !== id) } });
    setNotice("已撤回该人工证据修正；机器原始范围未被改写。");
  };

  return (
    <main className="workbench-shell" id="workspace">
      <header className="workbench-topbar">
        <Link className="brand brand-link" href="/"><span className="brand-mark">ST</span><span>SinterTrace</span></Link>
        <div className="case-heading"><span>{hasActive ? "当前案例" : "新分析"}</span><strong>{hasActive ? active.machine.analysis.targetMaterial : "等待粘贴文献"}</strong><small>{hasActive ? active.id : "blank workspace"}</small><i>{hasActive && semanticTrace(active) ? (llmAnalysisTrace(active)?.analysisStatus === "succeeded" || officialLlmTrace(active) ? "LLM 候选 · 校验器 V3.4" : "分析未完成 · 规则候选") : "新文本：在线混合分析"}</i></div>
        <div className="topbar-actions"><button type="button" className="primary-button compact new-task-button" onClick={newTask}>＋ 新建分析</button><div className="demo-account" title="演示身份仅用于操作归因，不代表正式账户权限"><span>DR</span><div><strong>{DEMO_REVIEWER.name}</strong><small>演示身份</small></div></div><label className="file-button" title="导入先前导出的完整分析记录或题目 JSON">导入 JSON<input type="file" accept="application/json,.json" onChange={(event) => { const file = event.target.files?.[0]; if (file) void loadJson(file); }} /></label><button type="button" className="secondary-button" title="导出可无损恢复证据与复核历史的完整记录" onClick={exportResults}>导出记录</button><button type="button" className="transfer-help-button" onClick={() => setShowTransferHelp(true)}>使用说明</button></div>
      </header>

      <section className="workbench-grid">
        <aside className="history-sidebar" aria-label="最近案例与操作历史">
          <div className="sidebar-head"><p className="panel-kicker">Workspace</p><h2>最近案例</h2><button type="button" className="sidebar-new-task" onClick={newTask}>＋ 新建分析</button></div>
          <input className="history-search" value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} placeholder="搜索材料或 ID" aria-label="搜索最近案例" />
          <div className="case-metrics"><span>确认 <strong>{counts.confirmed}</strong></span><span>复核 <strong>{counts.manual_review}</strong></span><span>未发现 <strong>{counts.not_found}</strong></span></div>
          <div className="recent-group"><p>官方示范 · 历史案例 {sharedLibraryState === "loading" ? "连接中" : sharedLibraryState === "ready" ? "已连接" : "离线"}</p>{!filteredRecords.length ? <div className="sidebar-empty">还没有历史案例。新建分析或从示例开始。</div> : filteredRecords.map((record) => { const row = displayDecision(record); const shared = sharedCaseMetadata(record); const trace = semanticTrace(record); return <button type="button" className={`recent-case ${hasActive && active.id === record.id ? "active" : ""}`} key={record.id} onClick={() => chooseRecord(record)}><span className={`case-dot ${row.status}`} /><span><strong>{record.machine.analysis.targetMaterial}{trace ? <em>LLM</em> : shared ? <em className={`shared-${shared.status}`}>{shared.status === "approved" ? "共享" : "已撤回"}</em> : isLocallySaved(record) ? <em>本地</em> : null}</strong><small>{record.id} · {statusLabel(record)}</small></span><b>{row.finalTemperatureC === null ? "—" : `${temperatureLabel(row.finalTemperatureC)}°`}</b></button>; })}</div>
          <div className="operation-history"><div className="history-title"><p>操作记录</p><span>{hasActive ? active.review.history.length : 0}</span></div>
            {!hasActive || !active.review.history.length ? <p className="history-empty">选择历史案例后查看人工操作。</p> : <ol>{[...active.review.history].reverse().map((item) => <li key={item.sequence}><button type="button" className={selectedAuditSequence === item.sequence ? "active" : ""} onClick={() => setSelectedAuditSequence(item.sequence)}><span>{item.action.replaceAll("_", " ")}</span><small>{new Date(item.at).toLocaleString("zh-CN", { hour12: false })}</small></button></li>)}</ol>}
            {selectedAudit ? <div className="history-detail"><strong>#{selectedAudit.sequence + 1} · {selectedAudit.from} → {selectedAudit.to}</strong><p>{selectedAudit.note ?? "本次操作没有附加说明。"}</p><small>操作人：{selectedAudit.reviewer}</small></div> : null}
            {hasActive && active.review.state === "resolved" ? <button type="button" className="undo-button" onClick={openReopenConfirm}>↶ 撤回最近人工结论</button> : null}
          </div>
          <Link className="sidebar-home" href="/">← 返回产品首页</Link>
        </aside>

        <section className="document-pane">
          <div className="pane-head"><div><p className="panel-kicker">Source document</p><h2>原文与证据</h2></div><span>{text.length} characters</span></div>
          {error ? <div className="error-banner" role="alert">{error}</div> : null}{notice ? <div className="notice-banner" role="status">{notice}</div> : null}
          <div className={`document-editor ${!hasActive ? "new-document" : ""}`}><div className="paste-callout"><div><strong>{hasActive ? "重新分析当前文本" : "粘贴一段新文献，开始分析"}</strong><span>支持直接 Ctrl+V，也可以授权浏览器一键读取剪贴板。</span></div><button type="button" className="paste-button" disabled={clipboardReading || analyzing} onClick={() => void pasteFromClipboard()}>{clipboardReading ? "读取中…" : "一键粘贴"}</button></div><label className="field compact-field"><span className="field-label">目标材料</span><input className="text-input" disabled={analyzing} value={material} onChange={(event) => setMaterial(event.target.value)} placeholder="例如 LiFePO4" /></label><label className="field"><span className="field-label">英文文献片段 <span className="field-hint">粘贴待分析的新文本</span></span><textarea className="text-area workbench-textarea" disabled={analyzing} value={text} onChange={(event) => setText(event.target.value)} placeholder="Paste an English literature excerpt here..." autoFocus={!hasActive} /></label><div className="form-actions"><button type="button" className="primary-button" disabled={analyzing} onClick={() => void analyze()}>{analyzing ? "语义抽取与校验中…" : "分析并生成证据链"}</button><button type="button" className="secondary-button" disabled={!hasActive || analyzing} onClick={saveActiveCase}>{hasActive && isLocallySaved(active) ? "更新本地案例" : "保存到本地"}</button><button type="button" className="text-button" disabled={analyzing} onClick={() => chooseRecord(initialRecords[0])}>载入示例</button></div><p className="local-privacy-note">左侧 6 条官方案例展示的是“LLM 语义候选 + V3.4 确定性校验”的共同结果；“需人工复核”表示候选已有，但证据尚不足以自动确认，并非模型调用失败。新文本由服务端调用可替换的 LLM 接口，API Key 不会进入浏览器；调用失败时只显示规则候选，不会伪装成“未发现”。</p></div>
          {hasActive ? <><div className="evidence-card document-evidence"><div className="evidence-card-head"><div><span className="evidence-label">Original evidence</span><strong>原文证据高亮</strong></div><div className="evidence-legend">{Object.entries(EVIDENCE_LABELS).map(([kind, label]) => <span key={kind}><i className={evidenceClass(kind as EvidenceKind)} />{label}</span>)}</div></div><HighlightedSource record={active} interactive={active.review.state === "in_review"} onSelection={setSelectedEvidenceSpan} />{active.review.state === "in_review" ? <div className="evidence-editor"><p>{selectedEvidenceSpan ? <>已选择：<strong>“{selectedEvidenceSpan.quote}”</strong></> : "拖选原文中的文字，再指定证据类型。"}</p><div>{EDITABLE_EVIDENCE_KINDS.map((kind) => <button type="button" className={evidenceClass(kind)} key={kind} onClick={() => addHumanEvidence(kind)}>标为{EVIDENCE_LABELS[kind]}</button>)}</div>{humanEvidenceAnnotations(active).map((item) => <button type="button" className="annotation-chip" key={item.id} onClick={() => removeHumanEvidence(item.id)}>人工{EVIDENCE_LABELS[item.kind]}：{item.span.quote} ×</button>)}</div> : <p className="evidence-edit-hint">进入人工复核后，可拖选原文并修正材料、工艺、温度或阶段的证据范围。</p>}</div><div className="evidence-integrity"><span>证据定位：UTF-16 offset</span><span>内容校验：SHA-256</span><span>机器原判：永久保留</span><span>人工修正：追加记录</span></div></> : <div className="blank-workspace"><span>01</span><h3>这是一个空白分析面</h3><p>左侧只显示已保存或共享的历史案例。现在可直接粘贴新文献，或载入一个演示案例了解流程。</p></div>}
        </section>

        <aside className={`event-pane ${!hasActive ? "event-pane-empty" : ""}`} aria-live="polite">
          {!hasActive ? <div className="empty-event-guide"><span>02</span><h2>证据链将在这里生成</h2><p>第一层 LLM 理解开放科研语言并提出候选；第二层确定性校验器核对原文、数字与材料关系，通过即自动确认，否则转人工复核。知识库不能绕过本次原文校验。</p><div><b>LLM 接口</b><strong>服务端在线接入 · 模型可替换</strong></div><div><b>当前分析</b><strong>LLM 候选 + 确定性校验器 V3.4</strong></div></div> : <>
          <div className="pane-head"><div><p className="panel-kicker">Decision & review</p><h2>事件链</h2></div><span className={`source-badge ${effective.source}`}>{effective.source === "human" ? "人工结论" : effective.source === "llm" ? "LLM 候选 + 程序校验" : effective.source === "degraded" ? "分析未完成 · 规则候选" : "规则候选"}</span></div>
          <div className="decision-card"><div><span className={`status-pill ${effective.status}`}>{statusLabel(active)}</span><div className="temperature">{temperatureLabel(effective.finalTemperatureC)}<span>°C</span></div></div><div className="evidence-grade"><span>证据等级</span><strong>{effective.source === "llm" ? (effective.status === "manual_review" ? "REVIEW" : "VERIFIED") : effective.source === "degraded" ? "UNAVAILABLE" : active.machine.decision.evidenceStrength.toUpperCase()}</strong><small>{effective.source === "human" ? "人工复核" : effective.source === "llm" ? "模型提议 · 程序校验" : effective.source === "degraded" ? "未形成业务结论" : "规则候选"}</small></div></div>
          <p className="decision-note">{decisionSummary(active)}</p><div className="reason-list">{(semanticTrace(active)?.analysisStatus === "succeeded" ? semanticTrace(active)?.reasonCodes : semanticTrace(active)?.failureCodes ?? active.machine.decision.reasonCodes).map((code) => <code key={code}>{code}</code>)}{effective.source === "human" ? <code>HUMAN_RESOLUTION</code> : null}</div>
          {semanticTrace(active)?.candidateEvents.length ? <section className="event-chain"><div className="section-title-row"><div><p className="panel-kicker">LLM semantic candidates</p><h3>LLM 语义事件候选</h3></div><span className="count-badge">{semanticTrace(active)!.candidateEvents.length}</span></div>{semanticTrace(active)!.candidateEvents.map((event, index) => <article className={`event-node ${semanticTrace(active)?.selectedEventId === event.id ? "selected" : ""}`} key={`llm-${event.id}`}><span className="event-index">{String(index + 1).padStart(2, "0")}</span><div className="event-content"><div><strong>{event.process}</strong><b>{event.temperatureQuotes.join(" / ") || "温度未报告"}</b></div><p>{event.triggerQuote || "未提供工艺触发词"}</p><div className="candidate-meta"><span className="link-strength moderate">LLM 候选</span><code>{event.materialQuotes.join(" · ") || event.contextQuote}</code></div></div></article>)}</section> : null}
          <section className="event-chain"><div className="section-title-row"><div><p className="panel-kicker">Candidate events</p><h3>工艺事件候选</h3></div><span className="count-badge">{active.machine.analysis.events.length}</span></div>
            {!active.machine.analysis.events.length ? <p className="empty-state">未识别到带温度的工艺事件。</p> : active.machine.analysis.events.map((event, index) => { const expression = temperatureById.get(event.temperatureExpressionId)!; const selectable = expression.shape === "single" && expression.normalizedValuesC.length === 1; return <article className={`event-node ${effective.candidateEventId === event.id ? "selected" : ""}`} key={event.id}><span className="event-index">{String(index + 1).padStart(2, "0")}</span><div className="event-content"><div><strong>{PROCESS_LABELS[event.process]}</strong><b>{eventValue(expression)}</b></div><p>{SHAPE_LABELS[expression.shape]} · {event.assertion} · {event.stage}</p><div className="candidate-meta"><span className={`link-strength ${event.targetLink.strength}`}>{event.targetLink.kind}</span><code>{expression.span.quote}</code></div>{active.review.state === "in_review" && selectable ? <button type="button" className="row-button solid" onClick={() => acceptCandidate(event.id)}>证据正确，接受此事件</button> : null}</div></article>; })}
          </section>
          <section className="review-box workbench-review"><div className="review-head"><div><p className="panel-kicker">Human review</p><h3>人工复核</h3></div><div className="review-head-actions"><button type="button" className="review-help-button" onClick={() => setShowTransferHelp(true)}>如何复核？</button><span className={`review-state ${active.review.state}`}>{active.review.state}</span></div></div>
            {active.review.state === "not_required" ? <div className="review-action-row"><p>仍可主动检查机器结论。</p><button type="button" className="secondary-button" onClick={() => reviewAction("REQUEST_REVIEW")}>请求复核</button></div> : null}
            {active.review.state === "queued" ? <div className="review-action-row"><p>已进入复核队列，机器原判不会被覆盖。</p><button type="button" className="primary-button compact" onClick={() => reviewAction("CLAIM")}>开始复核</button></div> : null}
            {active.review.state === "in_review" ? <div className="review-controls"><p>核对左侧高亮证据后，接受候选、修正温度或判定无结果。</p>{reviewError ? <div className="error-banner" role="alert">{reviewError}</div> : null}<label className="field"><span className="field-label">复核说明 <span className="field-hint">必填</span></span><textarea className="review-note" value={reviewNote} onChange={(event) => { setReviewNote(event.target.value); setReviewError(null); }} placeholder="记录判断依据" /></label><div className="manual-grid"><input className="text-input" inputMode="decimal" value={manualTemperature} onChange={(event) => setManualTemperature(event.target.value)} placeholder="温度 °C" aria-label="人工温度摄氏值" /><select className="text-input" value={manualEvidenceId} onChange={(event) => setManualEvidenceId(event.target.value)} aria-label="人工温度证据"><option value="">选择原文温度证据</option>{active.machine.analysis.temperatureExpressions.map((item) => <option value={item.id} key={item.id}>{item.span.quote}</option>)}</select><button type="button" className="secondary-button" onClick={resolveManual}>采用人工温度</button></div><div className="review-button-row"><button type="button" className="danger-button" onClick={resolveNotFound}>判定无结果</button><button type="button" className="text-button" onClick={() => reviewAction("RELEASE")}>暂不处理</button></div></div> : null}
            {active.review.state === "resolved" ? <div className="resolved-card"><strong>人工结论已保存</strong><p>{active.review.resolution?.note}</p><div className="resolved-actions"><button type="button" className="primary-button compact" disabled={sharing} onClick={shareActiveCase}>{sharing ? "正在同步…" : isSharedCase(active) ? "更新共享案例" : "加入共享案例库"}</button><button type="button" className="secondary-button" onClick={openReopenConfirm}>撤回并重新复核</button></div><small>案例库学习的是材料名称、别名和判断经验，不是可套用的历史答案。新文本仍须重新定位材料、工艺和温度的本次原文证据；机器候选、校验原因、人工修正与审计历史都会保留。</small></div> : null}
          </section></>}
        </aside>
      </section>

      {showTransferHelp ? <div className="modal-backdrop" role="presentation" onMouseDown={() => setShowTransferHelp(false)}><section className="confirm-dialog transfer-dialog" role="dialog" aria-modal="true" aria-labelledby="transfer-title" onMouseDown={(event) => event.stopPropagation()}><p className="panel-kicker">Workflow & records</p><h2 id="transfer-title">工作台使用说明</h2><p>人工复核的目标是核对当前文本证据、修正机器候选，并留下可审计的判断依据。</p><div className="review-guide"><article><span>01</span><strong>核对候选</strong><p>检查原文高亮和右侧事件链，确认材料、工艺、温度与阶段是否属于同一烧结事件。</p></article><article><span>02</span><strong>修正证据</strong><p>范围不准时，在原文中拖选文字并标为材料、工艺、温度或阶段；机器原始范围不会被覆盖。</p></article><article><span>03</span><strong>提交结论</strong><p>候选正确则接受事件；温度需修正则输入数值并选择原文温度证据；确无结果则判定无结果。不确定可暂不处理。</p></article><article><span>04</span><strong>保存与撤回</strong><p>提交后保留候选、理由和操作历史。误操作可撤回并重新复核，不会删除原记录。</p></article></div><div className="review-note-help"><strong>为什么“复核说明”必填？</strong><p>一句话记录接受、修正或拒绝候选的依据，可防止误触，并让后续人员理解材料传递、名称归一化或温度归属的判断。它会成为可审计的专家经验，而不是可直接套用的历史答案。</p><code>示例：700 °C 对应前驱体烧结，后文明确获得最终 LiFePO4 材料，因此确认该材料传递关系。</code></div><h3 className="transfer-section-title">记录导入与导出</h3><p>导入和导出不是只搬运一个温度，而是让证据链能够暂停、交接和继续复核。</p><div className="transfer-steps"><article><span>导入 JSON</span><strong>恢复已有工作</strong><p>可读取先前导出的完整记录，也兼容题目 cases JSON。完整记录会校验数据契约并恢复机器候选、证据、人工结论和审计历史。</p></article><article><span>导出记录</span><strong>保存可追溯结果</strong><p>导出当前工作区全部案例，便于备份、交接或稍后无损导回；文件不包含 API Key。</p></article><article><span>内置示例</span><strong>先体验一次往返</strong><p>p06 是证据完整并已自动确认的案例，可用它了解合法记录导入后的页面状态。</p></article></div><div className="knowledge-boundary"><strong>案例库边界</strong><p>案例库只帮助识别材料名、别名和判断方法。每次新分析只以当前复制文本为事实来源，历史温度不能成为本次结论。</p></div><div className="dialog-actions"><button type="button" className="secondary-button" onClick={() => setShowTransferHelp(false)}>关闭</button><button type="button" className="primary-button compact" onClick={importP06Example}>导入 p06 示例</button></div></section></div> : null}
      {showReopenConfirm ? <div className="modal-backdrop" role="presentation" onMouseDown={() => setShowReopenConfirm(false)}><section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="reopen-title" onMouseDown={(event) => event.stopPropagation()}><p className="panel-kicker">Audit-safe undo</p><h2 id="reopen-title">撤回最近人工结论？</h2><p>撤回后，该案例会重新进入复核队列。机器原判、原人工结论和全部操作历史不会删除。</p><div className="diff-preview"><div><span>当前</span><strong>{statusLabel(active)} · {temperatureLabel(effective.finalTemperatureC)} °C</strong></div><div><span>撤回后</span><strong>待复核 · 使用机器原判作为暂行结果</strong></div></div><label className="confirm-check"><input type="checkbox" checked={reopenAcknowledged} onChange={(event) => setReopenAcknowledged(event.target.checked)} /> 我已核对撤回影响</label><div className="dialog-actions"><button type="button" className="secondary-button" onClick={() => setShowReopenConfirm(false)}>取消</button><button type="button" className="danger-button" disabled={!reopenAcknowledged} onClick={reopenReview}>确认撤回</button></div></section></div> : null}
    </main>
  );
}
