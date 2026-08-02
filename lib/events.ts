import type {
  CandidateEvent,
  ClauseSegment,
  MaterialMention,
  P1Analysis,
  ProcessMention,
  SentenceSegment,
  StageKind,
  StageMention,
  TargetLink,
  TemperatureExpression,
  TextSpan,
} from "./domain.ts";
import {
  collectMaterialMentions,
  collectProcessMentions,
  collectStageMentions,
  collectTemperatureExpressions,
} from "./mentions.ts";
import { makeSpan, segmentClauses, segmentSentences } from "./text.ts";

function chooseProcess(
  temperature: TemperatureExpression,
  processes: ProcessMention[],
): ProcessMention | null {
  const sameClause = processes.filter((item) => item.clauseId === temperature.clauseId);
  const sameSentence = processes.filter((item) => item.sentenceId === temperature.sentenceId);
  const candidates = sameClause.length > 0 ? sameClause : sameSentence;
  if (candidates.length === 0) return null;

  const preceding = candidates
    .filter((item) => item.span.end <= temperature.span.start)
    .sort((a, b) => b.span.end - a.span.end);
  if (preceding.length > 0) return preceding[0];

  return [...candidates].sort(
    (a, b) => Math.abs(a.span.start - temperature.span.end) - Math.abs(b.span.start - temperature.span.end),
  )[0];
}
function targetLinkFor(
  temperature: TemperatureExpression,
  process: ProcessMention | null,
  materials: MaterialMention[],
  sentences: SentenceSegment[],
): TargetLink {
  const clauseId = process?.clauseId ?? temperature.clauseId;
  const sentenceId = process?.sentenceId ?? temperature.sentenceId;
  const sameClause = materials.filter((item) => item.clauseId === clauseId);
  if (sameClause.length > 0) {
    return {
      kind: "same_clause",
      strength: "strong",
      materialMentionIds: sameClause.map((item) => item.id),
    };
  }

  const sameSentence = materials.filter((item) => item.sentenceId === sentenceId);
  if (sameSentence.length > 0) {
    return {
      kind: "same_sentence",
      strength: "moderate",
      materialMentionIds: sameSentence.map((item) => item.id),
    };
  }

  const sentenceIndex = sentences.find((item) => item.id === sentenceId)?.index;
  if (sentenceIndex !== undefined) {
    const adjacent = materials.filter((item) => {
      const index = sentences.find((sentence) => sentence.id === item.sentenceId)?.index;
      return index !== undefined && Math.abs(index - sentenceIndex) === 1;
    });
    if (adjacent.length > 0) {
      return {
        kind: "adjacent_sentence",
        strength: "weak",
        materialMentionIds: adjacent.map((item) => item.id),
      };
    }
  }

  if (materials.length > 0) {
    return {
      kind: "document_context",
      strength: "weak",
      materialMentionIds: materials.map((item) => item.id),
    };
  }

  return { kind: "none", strength: "none", materialMentionIds: [] };
}

function stageFor(
  temperature: TemperatureExpression,
  process: ProcessMention | null,
  stages: StageMention[],
): { kind: StageKind; ids: string[] } {
  if (process?.kind === "pre_sintering") {
    return {
      kind: "intermediate",
      ids: stages.filter((item) => item.clauseId === process.clauseId).map((item) => item.id),
    };
  }

  const local = stages.filter(
    (item) => item.clauseId === (process?.clauseId ?? temperature.clauseId),
  );
  if (local.some((item) => item.kind === "final")) {
    return { kind: "final", ids: local.filter((item) => item.kind === "final").map((item) => item.id) };
  }
  if (temperature.shape === "series" || temperature.shape === "range") {
    return { kind: "experimental_variant", ids: local.map((item) => item.id) };
  }
  if (local.some((item) => item.kind === "experimental_variant")) {
    return {
      kind: "experimental_variant",
      ids: local.filter((item) => item.kind === "experimental_variant").map((item) => item.id),
    };
  }
  return { kind: "unknown", ids: local.map((item) => item.id) };
}

function sourceSpanFor(
  text: string,
  clause: ClauseSegment,
  temperature: TemperatureExpression,
  process: ProcessMention | null,
): TextSpan {
  const start = Math.min(clause.start, temperature.span.start, process?.span.start ?? clause.start);
  const end = Math.max(clause.end, temperature.span.end, process?.span.end ?? clause.end);
  return makeSpan(text, start, end);
}

function buildEvents(
  text: string,
  sentences: SentenceSegment[],
  clauses: ClauseSegment[],
  temperatures: TemperatureExpression[],
  processes: ProcessMention[],
  materials: MaterialMention[],
  stages: StageMention[],
): CandidateEvent[] {
  return temperatures.map((temperature, index) => {
    const process = chooseProcess(temperature, processes);
    const clause = clauses.find(
      (item) => item.id === (process?.clauseId ?? temperature.clauseId),
    );
    if (!clause) throw new Error(`${temperature.id}: missing clause`);
    const stage = stageFor(temperature, process, stages);
    return {
      id: `event_${index}`,
      sentenceId: process?.sentenceId ?? temperature.sentenceId,
      clauseId: clause.id,
      sourceSpan: sourceSpanFor(text, clause, temperature, process),
      processMentionId: process?.id ?? null,
      temperatureExpressionId: temperature.id,
      process: process?.kind ?? "unknown",
      assertion: process?.assertion ?? "affirmed",
      stage: stage.kind,
      stageMentionIds: stage.ids,
      targetLink: targetLinkFor(temperature, process, materials, sentences),
    };
  });
}

export function analyzeP1(targetMaterial: string, text: string): P1Analysis {
  const sentences = segmentSentences(text);
  const clauses = segmentClauses(text, sentences);
  const temperatureExpressions = collectTemperatureExpressions(text, sentences, clauses);
  const processMentions = collectProcessMentions(text, sentences, clauses);
  const stageMentions = collectStageMentions(text, sentences, clauses);
  const materialMentions = collectMaterialMentions(targetMaterial, text, sentences, clauses);
  const events = buildEvents(
    text,
    sentences,
    clauses,
    temperatureExpressions,
    processMentions,
    materialMentions,
    stageMentions,
  );

  return {
    targetMaterial,
    text,
    sentences,
    clauses,
    temperatureExpressions,
    processMentions,
    stageMentions,
    materialMentions,
    events,
  };
}
