import type {
  EffectiveDecision,
  EvidenceSpan,
  ExtractionRecordV2,
  MachineDecision,
  ReviewActionKind,
  ReviewHistoryEntry,
  ReviewRecord,
  ReviewResolution,
  ReviewState,
  TextSpan,
} from "./domain.ts";
import { evidenceIdsForEvents, sha256Utf8 } from "./evidence.ts";

interface ActionBase {
  reviewer: string;
  at: string;
  note?: string;
}

export type ReviewAction =
  | (ActionBase & { type: "REQUEST_REVIEW" })
  | (ActionBase & { type: "CLAIM" })
  | (ActionBase & { type: "RELEASE" })
  | (ActionBase & { type: "RESOLVE_ACCEPT_CANDIDATE"; candidateEventId: string })
  | (ActionBase & {
      type: "RESOLVE_MANUAL_TEMPERATURE";
      finalTemperatureC: number;
      evidenceSpan: TextSpan;
    })
  | (ActionBase & { type: "RESOLVE_NOT_FOUND" })
  | (ActionBase & { type: "REOPEN" });

const TRANSITIONS: Record<ReviewActionKind, Array<[ReviewState, ReviewState]>> = {
  REQUEST_REVIEW: [["not_required", "queued"]],
  CLAIM: [["queued", "in_review"]],
  RELEASE: [["in_review", "queued"]],
  RESOLVE_ACCEPT_CANDIDATE: [["in_review", "resolved"]],
  RESOLVE_MANUAL_TEMPERATURE: [["in_review", "resolved"]],
  RESOLVE_NOT_FOUND: [["in_review", "resolved"]],
  REOPEN: [["resolved", "queued"]],
};

function requireReviewer(value: string): string {
  const reviewer = value.trim();
  if (!reviewer) throw new Error("reviewer is required");
  return reviewer;
}

function requireTimestamp(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error("at must be an ISO-8601 UTC timestamp");
  }
  return value;
}

function requireNote(value: string | undefined): string {
  const note = value?.trim() ?? "";
  if (!note) throw new Error("resolution note is required");
  return note;
}

export function initialReview(decision: MachineDecision): ReviewRecord {
  return {
    state: decision.status === "manual_review" ? "queued" : "not_required",
    assignee: null,
    resolution: null,
    history: [],
  };
}

function nextState(current: ReviewState, action: ReviewActionKind): ReviewState {
  const transition = TRANSITIONS[action].find(([from]) => from === current);
  if (!transition) throw new Error(`${action} is not allowed from ${current}`);
  return transition[1];
}

function candidateResolution(
  record: ExtractionRecordV2,
  action: Extract<ReviewAction, { type: "RESOLVE_ACCEPT_CANDIDATE" }>,
  reviewer: string,
  at: string,
): ReviewResolution {
  const event = record.machine.analysis.events.find((item) => item.id === action.candidateEventId);
  if (!event) throw new Error(`unknown candidate event ${action.candidateEventId}`);
  const temperature = record.machine.analysis.temperatureExpressions.find(
    (item) => item.id === event.temperatureExpressionId,
  );
  if (!temperature || temperature.shape !== "single" || temperature.normalizedValuesC.length !== 1) {
    throw new Error("accepted candidate must contain one absolute temperature");
  }
  return {
    kind: "accepted_candidate",
    status: "confirmed",
    finalTemperatureC: temperature.normalizedValuesC[0],
    candidateEventId: event.id,
    evidenceSpanIds: evidenceIdsForEvents(record.machine.analysis, [event.id]),
    reviewer,
    resolvedAt: at,
    note: requireNote(action.note),
  };
}

function manualResolution(
  record: ExtractionRecordV2,
  action: Extract<ReviewAction, { type: "RESOLVE_MANUAL_TEMPERATURE" }>,
  reviewer: string,
  at: string,
): ReviewResolution {
  if (!Number.isFinite(action.finalTemperatureC)) throw new Error("manual temperature must be finite");
  const { evidenceSpan } = action;
  if (
    evidenceSpan.start < 0
    || evidenceSpan.end <= evidenceSpan.start
    || evidenceSpan.end > record.machine.analysis.text.length
    || evidenceSpan.quote !== record.machine.analysis.text.slice(evidenceSpan.start, evidenceSpan.end)
  ) throw new Error("manual evidence span must be a verbatim input slice");
  const expression = record.machine.analysis.temperatureExpressions.find(
    (item) => item.span.start === evidenceSpan.start
      && item.span.end === evidenceSpan.end
      && item.span.quote === evidenceSpan.quote,
  );
  if (!expression || expression.shape === "rate" || expression.normalizedValuesC.length === 0) {
    throw new Error("manual evidence must reference a parsed absolute temperature expression");
  }
  if (!expression.normalizedValuesC.some((value) => Math.abs(value - action.finalTemperatureC) < 0.005)) {
    throw new Error("manual temperature must match an explicit value in the selected evidence");
  }
  const evidence: EvidenceSpan = {
    id: `human_evidence_${record.review.history.length}`,
    kind: "temperature",
    sourceId: null,
    span: { ...evidenceSpan },
    quoteSha256: sha256Utf8(evidenceSpan.quote),
  };
  return {
    kind: "manual_temperature",
    status: "confirmed",
    finalTemperatureC: action.finalTemperatureC,
    candidateEventId: null,
    evidenceSpanIds: [evidence.id],
    manualEvidenceSpans: [evidence],
    reviewer,
    resolvedAt: at,
    note: requireNote(action.note),
  };
}

export function applyReviewAction(
  record: ExtractionRecordV2,
  action: ReviewAction,
): ExtractionRecordV2 {
  const reviewer = requireReviewer(action.reviewer);
  const at = requireTimestamp(action.at);
  const current = record.review;
  const to = nextState(current.state, action.type);
  if (current.history.length > 0 && Date.parse(at) < Date.parse(current.history.at(-1)!.at)) {
    throw new Error("review history timestamp cannot move backwards");
  }
  if (
    (action.type === "RELEASE" || action.type.startsWith("RESOLVE_"))
    && current.assignee !== reviewer
  ) throw new Error("only the current assignee may release or resolve a review");

  let resolution: ReviewResolution | null = current.resolution;
  if (action.type === "RESOLVE_ACCEPT_CANDIDATE") {
    resolution = candidateResolution(record, action, reviewer, at);
  } else if (action.type === "RESOLVE_MANUAL_TEMPERATURE") {
    resolution = manualResolution(record, action, reviewer, at);
  } else if (action.type === "RESOLVE_NOT_FOUND") {
    resolution = {
      kind: "not_found",
      status: "not_found",
      finalTemperatureC: null,
      candidateEventId: null,
      evidenceSpanIds: [],
      reviewer,
      resolvedAt: at,
      note: requireNote(action.note),
    };
  } else if (action.type === "REOPEN") {
    resolution = null;
  }

  const history: ReviewHistoryEntry = {
    sequence: current.history.length,
    action: action.type,
    from: current.state,
    to,
    at,
    reviewer,
    note: action.note?.trim() || null,
  };
  return {
    ...record,
    review: {
      state: to,
      assignee: action.type === "CLAIM" ? reviewer : to === "in_review" ? current.assignee : null,
      resolution,
      history: [...current.history, history],
    },
  };
}

export function effectiveDecision(record: ExtractionRecordV2): EffectiveDecision {
  const resolution = record.review.state === "resolved" ? record.review.resolution : null;
  if (resolution) {
    return {
      source: "human",
      status: resolution.status,
      finalTemperatureC: resolution.finalTemperatureC,
      candidateEventId: resolution.candidateEventId,
      evidenceSpanIds: resolution.evidenceSpanIds,
    };
  }
  return {
    source: "machine",
    status: record.machine.decision.status,
    finalTemperatureC: record.machine.decision.finalTemperatureC,
    candidateEventId: record.machine.decision.selectedCandidateEventId,
    evidenceSpanIds: record.machine.decision.primaryEvidenceSpanIds,
  };
}

export function allowedReviewActions(state: ReviewState): ReviewActionKind[] {
  return (Object.entries(TRANSITIONS) as Array<[ReviewActionKind, Array<[ReviewState, ReviewState]>]>)
    .filter(([, transitions]) => transitions.some(([from]) => from === state))
    .map(([action]) => action);
}
