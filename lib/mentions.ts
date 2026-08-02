import type {
  AssertionKind,
  ClauseSegment,
  MaterialMention,
  ProcessKind,
  ProcessMention,
  SentenceSegment,
  StageMention,
  TemperatureExpression,
  TemperatureShape,
  TemperatureUnit,
  TextSpan,
} from "./domain.ts";
import { findClauseAt, findSentenceAt, makeSpan } from "./text.ts";

const NUMBER = "-?\\d+(?:\\.\\d+)?";
const POSITIVE_NUMBER = "\\d+(?:\\.\\d+)?";
const UNIT = "(?:°\\s*C|℃|K|°\\s*F)";

interface RawTemperature {
  span: TextSpan;
  shape: TemperatureShape;
  rawValues: number[];
  rawUnit: TemperatureUnit;
  normalizedValuesC: number[];
  conversion: TemperatureExpression["conversion"];
  uncertaintyRaw?: number;
  uncertaintyC?: number;
  ratePer?: "s" | "min" | "h";
  normalizedRateCPerTime?: number;
}

function normalizeUnit(raw: string): TemperatureUnit {
  const unit = raw.replace(/\s/g, "").toUpperCase();
  if (unit.includes("F")) return "F";
  if (unit === "K") return "K";
  return "C";
}

function conversionFor(unit: TemperatureUnit): TemperatureExpression["conversion"] {
  if (unit === "K") return "kelvin_to_celsius";
  if (unit === "F") return "fahrenheit_to_celsius";
  return "identity";
}

function toCelsius(value: number, unit: TemperatureUnit): number {
  const converted = unit === "K"
    ? value - 273.15
    : unit === "F"
      ? ((value - 32) * 5) / 9
      : value;
  return Math.round(converted * 100) / 100;
}

function deltaToCelsius(value: number, unit: TemperatureUnit): number {
  const converted = unit === "F" ? (value * 5) / 9 : value;
  return Math.round(converted * 100) / 100;
}

function overlaps(span: TextSpan, existing: RawTemperature[]): boolean {
  return existing.some((item) => span.start < item.span.end && span.end > item.span.start);
}

function addMatches(
  text: string,
  existing: RawTemperature[],
  pattern: RegExp,
  create: (match: RegExpExecArray, span: TextSpan) => Omit<RawTemperature, "span">,
): void {
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const span = makeSpan(text, match.index, match.index + match[0].length);
    if (!overlaps(span, existing)) existing.push({ span, ...create(match, span) });
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
}

function normalizeRateUnit(raw: string): "s" | "min" | "h" {
  const value = raw.toLowerCase();
  if (value.startsWith("h")) return "h";
  if (value.startsWith("s")) return "s";
  return "min";
}

export function collectTemperatureExpressions(
  text: string,
  sentences: SentenceSegment[],
  clauses: ClauseSegment[],
): TemperatureExpression[] {
  const raw: RawTemperature[] = [];

  addMatches(
    text,
    raw,
    new RegExp(`(${NUMBER})\\s*(?:±|\\+\\s*\\/\\s*-)\\s*(${POSITIVE_NUMBER})\\s*(${UNIT})(?![A-Za-z])`, "gi"),
    (match) => {
      const unit = normalizeUnit(match[3]);
      return {
        shape: "uncertainty",
        rawValues: [Number(match[1])],
        rawUnit: unit,
        normalizedValuesC: [toCelsius(Number(match[1]), unit)],
        conversion: conversionFor(unit),
        uncertaintyRaw: Number(match[2]),
        uncertaintyC: deltaToCelsius(Number(match[2]), unit),
      };
    },
  );

  addMatches(
    text,
    raw,
    new RegExp(`\\bbetween\\s+(${NUMBER})\\s+(?:and|to)\\s+(${NUMBER})\\s*(${UNIT})(?![A-Za-z])`, "gi"),
    (match) => {
      const unit = normalizeUnit(match[3]);
      const values = [Number(match[1]), Number(match[2])];
      return {
        shape: "range",
        rawValues: values,
        rawUnit: unit,
        normalizedValuesC: values.map((value) => toCelsius(value, unit)),
        conversion: conversionFor(unit),
      };
    },
  );

  addMatches(
    text,
    raw,
    new RegExp(`(${NUMBER})\\s*(?:to|[-–—])\\s*(${NUMBER})\\s*(${UNIT})(?![A-Za-z])`, "gi"),
    (match) => {
      const unit = normalizeUnit(match[3]);
      const values = [Number(match[1]), Number(match[2])];
      return {
        shape: "range",
        rawValues: values,
        rawUnit: unit,
        normalizedValuesC: values.map((value) => toCelsius(value, unit)),
        conversion: conversionFor(unit),
      };
    },
  );

  addMatches(
    text,
    raw,
    new RegExp(`((?:${NUMBER}\\s*${UNIT}\\s*(?:,\\s*(?:and\\s+)?|\\s+(?:and|or)\\s+)){1,}${NUMBER}\\s*${UNIT})(?![A-Za-z])`, "gi"),
    (match) => {
      const pairs = [...match[1].matchAll(new RegExp(`(${NUMBER})\\s*(${UNIT})`, "gi"))];
      const units = pairs.map((pair) => normalizeUnit(pair[2]));
      const unit = units[0];
      const values = pairs.map((pair) => Number(pair[1]));
      return {
        shape: "series",
        rawValues: values,
        rawUnit: unit,
        normalizedValuesC: values.map((value, index) => toCelsius(value, units[index])),
        conversion: conversionFor(unit),
      };
    },
  );

  addMatches(
    text,
    raw,
    new RegExp(`((${NUMBER})(?:\\s*,\\s*${NUMBER})+(?:\\s*,?\\s*(?:and|or)\\s*${NUMBER})?|${NUMBER}\\s+(?:and|or)\\s+${NUMBER})\\s*(${UNIT})(?![A-Za-z])`, "gi"),
    (match) => {
      const unit = normalizeUnit(match[3]);
      const values = match[1].match(new RegExp(NUMBER, "g"))?.map(Number) ?? [];
      return {
        shape: "series",
        rawValues: values,
        rawUnit: unit,
        normalizedValuesC: values.map((value) => toCelsius(value, unit)),
        conversion: conversionFor(unit),
      };
    },
  );

  addMatches(
    text,
    raw,
    new RegExp(`(${NUMBER})\\s*(${UNIT})\\s*(?:\\/|per\\s+)(s(?:ec(?:ond)?)?|min(?:ute)?|h(?:our)?)(?:s)?(?![A-Za-z])`, "gi"),
    (match) => {
      const unit = normalizeUnit(match[2]);
      const value = Number(match[1]);
      return {
        shape: "rate",
        rawValues: [value],
        rawUnit: unit,
        normalizedValuesC: [],
        conversion: conversionFor(unit),
        ratePer: normalizeRateUnit(match[3]),
        normalizedRateCPerTime: deltaToCelsius(value, unit),
      };
    },
  );

  addMatches(
    text,
    raw,
    new RegExp(`(${NUMBER})\\s*(${UNIT})(?![A-Za-z])`, "gi"),
    (match) => {
      const unit = normalizeUnit(match[2]);
      const value = Number(match[1]);
      return {
        shape: "single",
        rawValues: [value],
        rawUnit: unit,
        normalizedValuesC: [toCelsius(value, unit)],
        conversion: conversionFor(unit),
      };
    },
  );

  return raw
    .sort((a, b) => a.span.start - b.span.start)
    .map((item, index) => {
      const sentence = findSentenceAt(sentences, item.span.start);
      const clause = findClauseAt(clauses, item.span.start);
      return {
        id: `temperature_${index}`,
        sentenceId: sentence.id,
        clauseId: clause.id,
        ...item,
      };
    });
}

const PROCESS_PATTERNS: Array<[ProcessKind, RegExp]> = [
  ["pre_sintering", /\bpre[- ]?sinter(?:ed|ing)?\b/gi],
  ["sintering", /\b(?:re[- ]?)?sinter(?:ed|ing)?\b/gi],
  ["calcination", /\bcalcin(?:e|ed|ing|ation)\b/gi],
  ["drying", /\bdri(?:ed|es|ying)\b/gi],
  ["annealing", /\banneal(?:ed|ing)?\b/gi],
  ["firing", /\bfir(?:e|ed|ing)\b/gi],
  ["heat_treatment", /\b(?:heat[- ]treat(?:ed|ing|ment)?|heat(?:ed|ing))\b/gi],
  ["measurement", /\b(?:measur(?:e|ed|ing|ement)|test(?:ed|ing)?|operating temperature)\b/gi],
];

function assertionAt(text: string, sentence: SentenceSegment, start: number): AssertionKind {
  const prefix = text.slice(sentence.start, start).toLowerCase();
  const nearby = prefix.slice(-80);
  if (/\b(?:not|never)\s+(?:\w+[ -]?){0,2}$/.test(nearby)) return "negated";
  if (/\b(?:may|might|could|would|should|can)\s+(?:\w+[ -]?){0,3}$/.test(nearby)) return "hypothetical";
  if (/\b(?:previous work|previously|prior work|the literature)\b/.test(prefix) || /\breported that\b/.test(prefix)) {
    return "cited";
  }
  return "affirmed";
}

export function collectProcessMentions(
  text: string,
  sentences: SentenceSegment[],
  clauses: ClauseSegment[],
): ProcessMention[] {
  const found: Array<Omit<ProcessMention, "id" | "sentenceId" | "clauseId" | "assertion">> = [];

  for (const [kind, pattern] of PROCESS_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const span = makeSpan(text, match.index, match.index + match[0].length);
      if (!found.some((item) => span.start < item.span.end && span.end > item.span.start)) {
        found.push({ kind, span });
      }
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }

  return found
    .sort((a, b) => a.span.start - b.span.start)
    .map((item, index) => {
      const sentence = findSentenceAt(sentences, item.span.start);
      const clause = findClauseAt(clauses, item.span.start);
      return {
        ...item,
        id: `process_${index}`,
        sentenceId: sentence.id,
        clauseId: clause.id,
        assertion: assertionAt(text, sentence, item.span.start),
      };
    });
}

const STAGE_PATTERNS: Array<[StageMention["kind"], RegExp]> = [
  ["final", /\b(?:finally|final)\b/gi],
  ["intermediate", /\b(?:pre[- ]?sinter(?:ed|ing)?|first)\b/gi],
  ["experimental_variant", /\b(?:different temperatures?|respectively|another condition)\b/gi],
];

export function collectStageMentions(
  text: string,
  sentences: SentenceSegment[],
  clauses: ClauseSegment[],
): StageMention[] {
  const found: Array<Omit<StageMention, "id" | "sentenceId" | "clauseId">> = [];
  for (const [kind, pattern] of STAGE_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      found.push({
        kind,
        span: makeSpan(text, match.index, match.index + match[0].length),
      });
      if (match[0].length === 0) pattern.lastIndex += 1;
    }
  }
  return found
    .sort((a, b) => a.span.start - b.span.start)
    .map((item, index) => {
      const sentence = findSentenceAt(sentences, item.span.start);
      const clause = findClauseAt(clauses, item.span.start);
      return {
        ...item,
        id: `stage_${index}`,
        sentenceId: sentence.id,
        clauseId: clause.id,
      };
    });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function collectMaterialMentions(
  targetMaterial: string,
  text: string,
  sentences: SentenceSegment[],
  clauses: ClauseSegment[],
): MaterialMention[] {
  const target = targetMaterial.trim();
  if (!target) return [];
  const pattern = new RegExp(escapeRegExp(target), "gi");
  const mentions: MaterialMention[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const span = makeSpan(text, match.index, match.index + match[0].length);
    const sentence = findSentenceAt(sentences, span.start);
    const clause = findClauseAt(clauses, span.start);
    mentions.push({
      id: `material_${mentions.length}`,
      span,
      sentenceId: sentence.id,
      clauseId: clause.id,
      kind: "target",
    });
    if (match[0].length === 0) pattern.lastIndex += 1;
  }
  return mentions;
}
