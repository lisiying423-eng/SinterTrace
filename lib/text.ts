import type { ClauseSegment, SentenceSegment, TextSpan } from "./domain.ts";

const PROCESS_TRIGGER_SOURCE = [
  "pre[- ]?sinter(?:ed|ing)?",
  "(?:re[- ]?)?sinter(?:ed|ing)?",
  "calcin(?:e|ed|ing|ation)",
  "dri(?:ed|es|ying)",
  "anneal(?:ed|ing)?",
  "fir(?:e|ed|ing)",
  "heat[- ]treat(?:ed|ing|ment)?",
  "heat(?:ed|ing)",
  "measur(?:e|ed|ing|ement)",
  "test(?:ed|ing)?",
].join("|");

const CLAUSE_BOUNDARY = new RegExp(
  [
    ";",
    `,(?=\\s*(?:(?:and|but)\\s+)?(?:(?:finally|subsequently|then)\\s+)?(?:${PROCESS_TRIGGER_SOURCE})\\b)`,
    `\\s+(?=(?:whereas|while)\\s+)`,
    `\\s+(?=(?:and\\s+)?(?:finally|subsequently|then)\\s+(?:${PROCESS_TRIGGER_SOURCE})\\b)`,
  ].join("|"),
  "gi",
);

export function makeSpan(text: string, start: number, end: number): TextSpan {
  if (start < 0 || end <= start || end > text.length) {
    throw new RangeError(`Invalid text span [${start}, ${end}) for length ${text.length}`);
  }
  return { start, end, quote: text.slice(start, end) };
}
function trimBounds(text: string, start: number, end: number): [number, number] | null {
  while (start < end && /\s/.test(text[start])) start += 1;
  while (end > start && /\s/.test(text[end - 1])) end -= 1;
  return end > start ? [start, end] : null;
}

export function segmentSentences(text: string): SentenceSegment[] {
  const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  const sentences: SentenceSegment[] = [];

  for (const item of segmenter.segment(text)) {
    const bounds = trimBounds(text, item.index, item.index + item.segment.length);
    if (!bounds) continue;
    const [start, end] = bounds;
    const index = sentences.length;
    sentences.push({
      id: `sentence_${index}`,
      index,
      ...makeSpan(text, start, end),
    });
  }

  return sentences;
}

export function segmentClauses(
  text: string,
  sentences: SentenceSegment[],
): ClauseSegment[] {
  const clauses: ClauseSegment[] = [];

  for (const sentence of sentences) {
    const local = sentence.quote;
    const boundaries: number[] = [0];
    CLAUSE_BOUNDARY.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CLAUSE_BOUNDARY.exec(local)) !== null) {
      boundaries.push(match.index + match[0].length);
      if (match[0].length === 0) CLAUSE_BOUNDARY.lastIndex += 1;
    }
    boundaries.push(local.length);

    for (let index = 0; index < boundaries.length - 1; index += 1) {
      const rawStart = sentence.start + boundaries[index];
      const rawEnd = sentence.start + boundaries[index + 1];
      const bounds = trimBounds(text, rawStart, rawEnd);
      if (!bounds) continue;
      const [start, end] = bounds;
      const clauseIndex = clauses.length;
      clauses.push({
        id: `clause_${clauseIndex}`,
        index: clauseIndex,
        sentenceId: sentence.id,
        sentenceIndex: sentence.index,
        ...makeSpan(text, start, end),
      });
    }
  }

  return clauses;
}

export function findSentenceAt(
  sentences: SentenceSegment[],
  position: number,
): SentenceSegment {
  const sentence = sentences.find((item) => position >= item.start && position < item.end);
  if (!sentence) throw new Error(`No sentence contains offset ${position}`);
  return sentence;
}

export function findClauseAt(
  clauses: ClauseSegment[],
  position: number,
): ClauseSegment {
  const clause = clauses.find((item) => position >= item.start && position < item.end);
  if (!clause) throw new Error(`No clause contains offset ${position}`);
  return clause;
}
