import { open } from "node:fs/promises";

export interface AuditEvent {
  timestamp?: string;
  [key: string]: unknown;
}

/**
 * Append one JSONL audit event and enforce owner-only permissions even when
 * the audit file already existed with broader permissions.
 * Errors are intentionally propagated so write callers can fail closed.
 */
export async function appendAuditRecord(path: string, event: AuditEvent): Promise<void> {
  const record = { ...event, timestamp: event.timestamp ?? new Date().toISOString() };
  const handle = await open(path, "a", 0o600);
  try {
    // The creation mode is ignored for existing files; chmod the opened file
    // itself so the permission check does not depend on the path after open().
    await handle.chmod(0o600);
    await handle.writeFile(JSON.stringify(record) + "\n", "utf8");
    // Flush the approval record before allowing the caller to dispatch a write.
    await handle.sync();
  } finally {
    await handle.close();
  }
}
