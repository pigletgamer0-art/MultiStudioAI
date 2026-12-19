import { describe, expect, it, vi } from "vitest";
import { dispatchWithRequiredAudit } from "./write-dispatch.js";

describe("fail-closed write dispatch", () => {
  it("never dispatches a write when durable audit persistence fails", async () => {
    const audit = vi.fn().mockRejectedValue(new Error("disk unavailable"));
    const dispatch = vi.fn().mockResolvedValue("should-not-run");

    await expect(dispatchWithRequiredAudit(false, audit, dispatch)).rejects.toThrow("disk unavailable");

    expect(audit).toHaveBeenCalledOnce();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("records approval before dispatching a write", async () => {
    const events: string[] = [];
    const result = await dispatchWithRequiredAudit(
      false,
      async () => { events.push("audit"); },
      async () => { events.push("dispatch"); return "ok"; }
    );

    expect(result).toBe("ok");
    expect(events).toEqual(["audit", "dispatch"]);
  });

  it("does not require write-approval auditing for read-only operations", async () => {
    const audit = vi.fn();
    const dispatch = vi.fn().mockResolvedValue("read-result");

    await expect(dispatchWithRequiredAudit(true, audit, dispatch)).resolves.toBe("read-result");

    expect(audit).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledOnce();
  });
});
