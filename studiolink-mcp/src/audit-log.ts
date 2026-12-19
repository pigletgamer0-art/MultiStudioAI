import { appendFile } from "node:fs/promises";

export interface AuditEvent {
  timestamp?: string;
  [key: string]: unknown;
}

/** Append one JSONL audit event. Errors are intentionally propagated to callers. */
export async function appendAuditRecord(path: string, event: AuditEvent): Promise<void> {
  const record = { ...event, timestamp: event.timestamp ?? new Date().toISOString() };
  await appendFile(path, JSON.stringify(record) + "\\n", { mode: 0o600 });
}
