import { createV2Export } from "./contract.ts";
import type { ExtractionRecordV2 } from "./domain.ts";

export const DEMO_REVIEWER = {
  id: "demo-reviewer",
  name: "Demo Reviewer",
} as const;

export const SHARED_CASE_EXTENSION_KEY = "sharedCase";

export type SharedCaseStatus = "approved" | "reopened";

export interface SharedCaseMetadata {
  status: SharedCaseStatus;
  curatorId: string;
  curatorName: string;
  sharedAt: string;
  updatedAt: string;
}

function metadataOf(record: ExtractionRecordV2): SharedCaseMetadata | null {
  const value = record.extensions[SHARED_CASE_EXTENSION_KEY];
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<SharedCaseMetadata>;
  if (
    (candidate.status !== "approved" && candidate.status !== "reopened")
    || typeof candidate.curatorId !== "string"
    || typeof candidate.curatorName !== "string"
    || typeof candidate.sharedAt !== "string"
    || typeof candidate.updatedAt !== "string"
  ) return null;
  return candidate as SharedCaseMetadata;
}

export function sharedCaseMetadata(record: ExtractionRecordV2): SharedCaseMetadata | null {
  return metadataOf(record);
}

export function isSharedCase(record: ExtractionRecordV2): boolean {
  return metadataOf(record) !== null;
}

export function prepareSharedCase(
  record: ExtractionRecordV2,
  at: string,
): ExtractionRecordV2 {
  if (record.review.state !== "resolved" || !record.review.resolution) {
    throw new Error("只有已完成人工复核的案例才能加入共享案例库。");
  }
  const previous = metadataOf(record);
  const next: ExtractionRecordV2 = {
    ...record,
    extensions: {
      ...record.extensions,
      [SHARED_CASE_EXTENSION_KEY]: {
        status: "approved",
        curatorId: DEMO_REVIEWER.id,
        curatorName: DEMO_REVIEWER.name,
        sharedAt: previous?.sharedAt ?? at,
        updatedAt: at,
      } satisfies SharedCaseMetadata,
    },
  };
  createV2Export([next], at);
  return next;
}

export function prepareReopenedSharedCase(
  record: ExtractionRecordV2,
  at: string,
): ExtractionRecordV2 {
  const previous = metadataOf(record);
  if (!previous) throw new Error("该案例尚未进入共享案例库。");
  if (record.review.state !== "queued") throw new Error("撤回后的共享案例必须处于待复核状态。");
  const next: ExtractionRecordV2 = {
    ...record,
    extensions: {
      ...record.extensions,
      [SHARED_CASE_EXTENSION_KEY]: {
        ...previous,
        status: "reopened",
        curatorId: DEMO_REVIEWER.id,
        curatorName: DEMO_REVIEWER.name,
        updatedAt: at,
      } satisfies SharedCaseMetadata,
    },
  };
  createV2Export([next], at);
  return next;
}
