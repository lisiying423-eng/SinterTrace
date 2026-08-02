export type ProcessKind =
  | "sintering"
  | "calcination"
  | "heat_treatment"
  | "temperature_only";

export type ReviewStatus = "confirmed" | "manual_review";

export interface SourceInfo {
  doi?: string;
  pmcid?: string;
  section?: string;
  license?: string;
}

export interface LiteratureCase {
  id: string;
  target_material: string;
  text: string;
  source?: SourceInfo;
}

export interface TemperatureCandidate {
  raw: string;
  value: number;
  unit: "C" | "K" | "F";
  celsius: number;
  process: ProcessKind;
  sentence: string;
  targetMentioned: boolean;
}

export interface ExtractionResult {
  material: string;
  temperatureC: number | null;
  status: ReviewStatus;
  confidence: number;
  evidence: string | null;
  candidates: TemperatureCandidate[];
  reasonCodes: string[];
  summary: string;
}

const PROCESS_PATTERNS: Array<[ProcessKind, RegExp]> = [
  ["sintering", /\bsinter(?:ed|ing)?\b/i],
  ["calcination", /\bcalcin(?:e|ed|ing|ation)\b/i],
  ["heat_treatment", /\b(?:anneal(?:ed|ing)?|heat[- ]treat(?:ed|ment)?)\b/i],
];

const TEMPERATURE_GROUP =
  /((?:\d+(?:\.\d+)?\s*(?:(?:,\s*)|(?:and\s+)|(?:or\s+)|(?:to\s+)|(?:[-–—]\s*))?)+)\s*(°\s*C|℃|K|°\s*F)\b/gi;

function splitSentences(text: string): string[] {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  return [...segmenter.segment(text)]
    .map(({ segment }) => segment.trim())
    .filter(Boolean);
}

function normalizeMaterial(value: string): string {
  return value.toLowerCase().replace(/[\s_–—-]+/g, "");
}

function detectProcess(sentence: string): ProcessKind {
  for (const [kind, pattern] of PROCESS_PATTERNS) {
    if (pattern.test(sentence)) return kind;
  }
  return "temperature_only";
}

function normalizeUnit(rawUnit: string): "C" | "K" | "F" {
  const normalized = rawUnit.replace(/\s/g, "").toUpperCase();
  if (normalized.includes("F")) return "F";
  if (normalized === "K") return "K";
  return "C";
}

function toCelsius(value: number, unit: "C" | "K" | "F"): number {
  const converted =
    unit === "K" ? value - 273.15 : unit === "F" ? ((value - 32) * 5) / 9 : value;
  return Math.round(converted * 100) / 100;
}

function collectCandidates(material: string, text: string): TemperatureCandidate[] {
  const normalizedTarget = normalizeMaterial(material);
  const candidates: TemperatureCandidate[] = [];

  for (const sentence of splitSentences(text)) {
    const process = detectProcess(sentence);
    const targetMentioned = normalizeMaterial(sentence).includes(normalizedTarget);
    TEMPERATURE_GROUP.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = TEMPERATURE_GROUP.exec(sentence)) !== null) {
      const unit = normalizeUnit(match[2]);
      const values = match[1].match(/\d+(?:\.\d+)?/g) ?? [];
      for (const raw of values) {
        const value = Number(raw);
        candidates.push({
          raw: `${raw} ${match[2].replace(/\s/g, "")}`,
          value,
          unit,
          celsius: toCelsius(value, unit),
          process,
          sentence,
          targetMentioned,
        });
      }
    }
  }

  return candidates;
}

function uniqueTemperatures(candidates: TemperatureCandidate[]): number[] {
  return [...new Set(candidates.map((candidate) => candidate.celsius))];
}

export function extractSinteringTemperature(
  material: string,
  text: string,
): ExtractionResult {
  const cleanMaterial = material.trim();
  const cleanText = text.trim();

  if (!cleanMaterial || !cleanText) {
    return {
      material: cleanMaterial,
      temperatureC: null,
      status: "manual_review",
      confidence: 0,
      evidence: null,
      candidates: [],
      reasonCodes: ["missing_input"],
      summary: "材料名或文献片段为空，无法自动抽取。",
    };
  }

  const candidates = collectCandidates(cleanMaterial, cleanText);
  const sintering = candidates.filter((candidate) => candidate.process === "sintering");
  const distinctSintering = uniqueTemperatures(sintering);
  const targetAppears = normalizeMaterial(cleanText).includes(normalizeMaterial(cleanMaterial));

  if (distinctSintering.length === 1 && targetAppears) {
    const chosen = sintering.find((candidate) => candidate.targetMentioned) ?? sintering[0];
    const direct = chosen.targetMentioned;
    return {
      material: cleanMaterial,
      temperatureC: distinctSintering[0],
      status: "confirmed",
      confidence: direct ? 0.96 : 0.84,
      evidence: chosen.sentence,
      candidates,
      reasonCodes: direct
        ? ["single_sintering_temperature", "target_in_evidence"]
        : ["single_sintering_temperature", "target_in_context"],
      summary: direct
        ? "检测到唯一且与目标材料同句出现的明确烧结温度。"
        : "检测到唯一烧结温度，目标材料仅在上下文中出现。",
    };
  }

  if (distinctSintering.length > 1) {
    return {
      material: cleanMaterial,
      temperatureC: null,
      status: "manual_review",
      confidence: 0.58,
      evidence: sintering[0]?.sentence ?? null,
      candidates,
      reasonCodes: ["multiple_sintering_temperatures", "conflicting_candidates"],
      summary: `检测到 ${distinctSintering.length} 个不同烧结温度，无法安全确定唯一最终值。`,
    };
  }

  if (sintering.length === 1 && !targetAppears) {
    return {
      material: cleanMaterial,
      temperatureC: null,
      status: "manual_review",
      confidence: 0.4,
      evidence: sintering[0].sentence,
      candidates,
      reasonCodes: ["target_material_not_found", "weak_material_link"],
      summary: "发现烧结温度，但文本未明确提及目标材料，需人工确认指代关系。",
    };
  }

  const calcination = candidates.filter((candidate) => candidate.process === "calcination");
  if (calcination.length > 0) {
    return {
      material: cleanMaterial,
      temperatureC: null,
      status: "manual_review",
      confidence: 0.32,
      evidence: calcination[0].sentence,
      candidates,
      reasonCodes: ["calcination_only", "no_explicit_sintering"],
      summary: "文本仅出现煅烧/预烧温度，不能将其直接当作最终烧结温度。",
    };
  }

  return {
    material: cleanMaterial,
    temperatureC: null,
    status: "manual_review",
    confidence: candidates.length > 0 ? 0.22 : 0.08,
    evidence: candidates[0]?.sentence ?? null,
    candidates,
    reasonCodes: ["no_explicit_sintering", "insufficient_evidence"],
    summary: "没有找到足以支持最终烧结温度的明确原文证据。",
  };
}

export function extractCase(input: LiteratureCase): ExtractionResult {
  return extractSinteringTemperature(input.target_material, input.text);
}
