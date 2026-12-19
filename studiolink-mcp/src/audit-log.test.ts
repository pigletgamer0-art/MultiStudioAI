import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendAuditRecord } from "./audit-log.js";

let directory: string | undefined;

afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = undefined;
});

describe("audit log", () => {
  it("writes one parseable JSON object per line", async () => {
    directory = await mkdtemp(join(tmpdir(), "studiolink-audit-"));
    const path = join(directory, "audit.jsonl");
    await appendAuditRecord(path, { timestamp: "2026-12-18T12:00:00.000Z", outcome: "approved-dispatch", requestId: "test-12345678" });
    await appendAuditRecord(path, { timestamp: "2026-12-18T12:00:01.000Z", outcome: "success", requestId: "test-12345678" });
    const lines = (await readFile(path, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines.map(line => JSON.parse(line).outcome)).toEqual(["approved-dispatch", "success"]);
  });

  it("restricts permissions on a pre-existing audit file", async () => {
    if (process.platform === "win32") return;
    directory = await mkdtemp(join(tmpdir(), "studiolink-audit-"));
    const path = join(directory, "audit.jsonl");
    await writeFile(path, "");
    await chmod(path, 0o644);
    await appendAuditRecord(path, { outcome: "approved-dispatch" });
    const permissions = (await stat(path)).mode & 0o777;
    expect(permissions).toBe(0o600);
  });

  it("propagates write failures so callers can fail closed", async () => {
    await expect(appendAuditRecord(join(tmpdir(), "missing-studiolink-dir", "audit.jsonl"), { outcome: "approved-dispatch" })).rejects.toThrow();
  });
});
