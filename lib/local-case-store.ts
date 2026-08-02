import { createV2Export, parseV2Export, serializeV2Export } from "./contract.ts";
import type { ExtractionRecordV2 } from "./domain.ts";

export const LOCAL_CASE_STORE_KEY = "sintertrace.local-case-store.v1";

export function isLocallySaved(record: ExtractionRecordV2): boolean {
  return record.extensions.localSaved === true;
}

export function markLocallySaved(record: ExtractionRecordV2, savedAt: string): ExtractionRecordV2 {
  return {
    ...record,
    extensions: {
      ...record.extensions,
      localSaved: true,
      localSavedAt: savedAt,
    },
  };
}

export function serializeLocalCaseStore(records: ExtractionRecordV2[], savedAt: string): string {
  const savedRecords = records.filter(isLocallySaved);
  const payload = createV2Export(savedRecords, savedAt);
  payload.extensions = {
    storage: "browser_local",
    privacy: "device_only",
  };
  return serializeV2Export(payload);
}

export function parseLocalCaseStore(raw: string): ExtractionRecordV2[] {
  const payload = parseV2Export(raw);
  if (payload.extensions.storage !== "browser_local" || payload.extensions.privacy !== "device_only") {
    throw new Error("unsupported local case store metadata");
  }
  if (payload.records.some((record) => !isLocallySaved(record))) {
    throw new Error("local case store contains an unmarked record");
  }
  return payload.records;
}
