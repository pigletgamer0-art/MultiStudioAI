import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import type { Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBridgeServer } from "./bridge-agent.js";
import type { EditorCapabilities, ToolName } from "./contracts.js";
import type { BridgeServerOptions } from "./bridge-agent.js";
import type { AuditEvent } from "./audit-log.js";

const TOKEN = "integration-test-token-0123456789abcdef";
let server: Server | undefined;
let baseUrl = "";
let auditDirectory = "";

function makeAdapter() {
  const capabilities: EditorCapabilities = {
    editor: "rustudio", version: "test", connected: true, tools: ["get_project", "create_part"]
  };
  return {
    capabilities: vi.fn(async () => capabilities),
    call: vi.fn(async (_tool: ToolName, _args: Record<string, unknown>, _signal?: AbortSignal) => ({ called: true })),
    connect: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined)
  };
}

async function startServer(overrides: Partial<BridgeServerOptions> = {}) {
  auditDirectory = await mkdtemp(join(tmpdir(), "studiolink-bridge-test-"));
  const adapter = makeAdapter();
  const options: BridgeServerOptions = {
    token: TOKEN,
    auditPath: join(auditDirectory, "audit.jsonl"),
    rateLimit: 60,
    ...overrides,
    rustudio: overrides.rustudio ?? adapter
  };
  server = createBridgeServer(options);
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
  return { adapter, options };
}

async function stopServer() {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  }
  server = undefined;
  if (auditDirectory) await rm(auditDirectory, { recursive: true, force: true });
  auditDirectory = "";
}

function authHeaders(extra: Record<string, string> = {}) {
  return { authorization: `Bearer ${TOKEN}`, ...extra };
}

async function postTool(payload: unknown, contentType = "application/json") {
  return fetch(`${baseUrl}/v1/tools/call`, {
    method: "POST",
    headers: authHeaders({ "content-type": contentType }),
    body: JSON.stringify(payload)
  });
}

const readRequest = {
  id: "request-0001",
  editor: "rustudio",
  tool: "get_project",
  arguments: {}
};

afterEach(async () => {
  await stopServer();
  vi.restoreAllMocks();
});

describe("Bridge HTTP integration", () => {
  it("creates an inert server until the caller explicitly listens", async () => {
    const adapter = makeAdapter();
    const built = createBridgeServer({
      token: TOKEN,
      auditPath: join(tmpdir(), "studiolink-inert-test.jsonl"),
      rateLimit: 60,
      rustudio: adapter
    });
    expect(built.listening).toBe(false);
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it("rejects missing authentication and non-JSON media types", async () => {
    const { adapter } = await startServer();
    const unauthenticated = await fetch(`${baseUrl}/health`);
    expect(unauthenticated.status).toBe(401);

    const unsupported = await postTool(readRequest, "application/jsonp");
    expect(unsupported.status).toBe(415);
    expect(adapter.call).not.toHaveBeenCalled();
  });

  it("dispatches a validated read-only request through the injected adapter", async () => {
    const { adapter } = await startServer();
    const response = await postTool(readRequest);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ id: readRequest.id, ok: true, data: { called: true } });
    expect(adapter.call).toHaveBeenCalledWith("get_project", { editor: "rustudio" }, expect.any(AbortSignal));
  });

  it("aborts editor work when the HTTP caller disconnects and audits the outcome as unknown", async () => {
    let finishDispatch!: () => void;
    const dispatchGate = new Promise<void>(resolve => { finishDispatch = resolve; });
    const adapter = makeAdapter();
    let operationSignal: AbortSignal | undefined;
    adapter.call.mockImplementation(async (_tool, _args, signal) => {
      operationSignal = signal;
      await dispatchGate;
      return { called: true };
    });
    await startServer({ rustudio: adapter });

    const controller = new AbortController();
    const request = fetch(`${baseUrl}/v1/tools/call`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(readRequest),
      signal: controller.signal
    });
    await vi.waitFor(() => expect(adapter.call).toHaveBeenCalledOnce());
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(operationSignal?.aborted).toBe(true));

    finishDispatch();
    await vi.waitFor(async () => {
      const records = await readFile(join(auditDirectory, "audit.jsonl"), "utf8");
      expect(records).toContain("client-disconnected-unknown");
    });
  });

  it("does not dispatch a write if the caller disconnects while approval audit is being persisted", async () => {
    let releaseAudit!: () => void;
    let markAuditStarted!: () => void;
    const auditGate = new Promise<void>(resolve => { releaseAudit = resolve; });
    const auditStarted = new Promise<void>(resolve => { markAuditStarted = resolve; });
    const outcomes: string[] = [];
    const auditWriter = vi.fn(async (_path: string, event: AuditEvent) => {
      if (event.outcome === "approved-dispatch") {
        markAuditStarted();
        await auditGate;
      } else if (typeof event.outcome === "string") {
        outcomes.push(event.outcome);
      }
    });
    const { adapter } = await startServer({
      confirmOperation: async () => true,
      appendAuditRecord: auditWriter
    });
    const clientRequest = httpRequest(new URL("/v1/tools/call", baseUrl), {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" })
    });
    clientRequest.on("error", () => undefined);
    clientRequest.end(JSON.stringify({
      id: "request-0005",
      editor: "rustudio",
      tool: "create_part",
      arguments: { name: "MustNotBeCreated" }
    }));

    await auditStarted;
    clientRequest.destroy();
    await new Promise<void>(resolve => clientRequest.once("close", resolve));
    // Give the server's socket-close event a turn to abort the operation before
    // the deliberately blocked audit writer is released.
    await new Promise(resolve => setTimeout(resolve, 25));
    releaseAudit();
    await vi.waitFor(() => expect(outcomes).toContain("client-disconnected-before-dispatch"));
    expect(adapter.call).not.toHaveBeenCalled();
  });

  it("rejects Mobile Studio calls while its adapter is disconnected", async () => {
    const { adapter } = await startServer();
    const response = await postTool({ ...readRequest, editor: "mobile-studio" });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "EDITOR_DISCONNECTED" } });
    expect(adapter.call).not.toHaveBeenCalled();
  });

  it("requires local approval for writes and never dispatches a denied operation", async () => {
    const approval = vi.fn(async () => false);
    const { adapter } = await startServer({ confirmOperation: approval });
    const response = await postTool({
      id: "request-0002",
      editor: "rustudio",
      tool: "create_part",
      arguments: { name: "TestPart" }
    });
    expect(response.status).toBe(403);
    expect(approval).toHaveBeenCalledOnce();
    expect(adapter.call).not.toHaveBeenCalled();
  });

  it("fails closed when the approval audit record cannot be persisted", async () => {
    const auditWriter = vi.fn(async () => { throw new Error("simulated disk failure"); });
    const { adapter } = await startServer({
      confirmOperation: async () => true,
      appendAuditRecord: auditWriter
    });
    const response = await postTool({
      id: "request-0003",
      editor: "rustudio",
      tool: "create_part",
      arguments: { name: "MustNotDispatch" }
    });
    expect(response.status).toBe(502);
    expect(auditWriter).toHaveBeenCalled();
    expect(adapter.call).not.toHaveBeenCalled();
  });

  it("persists the write approval record before invoking the editor adapter", async () => {
    const { adapter, options } = await startServer({ confirmOperation: async () => true });
    const response = await postTool({
      id: "request-0004",
      editor: "rustudio",
      tool: "create_part",
      arguments: { name: "ApprovedPart" }
    });
    expect(response.status).toBe(200);
    expect(adapter.call).toHaveBeenCalledOnce();
    const records = (await readFile(options.auditPath, "utf8")).trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
    expect(records[0]).toMatchObject({ requestId: "request-0004", outcome: "approved-dispatch" });
    expect(records[1]).toMatchObject({ requestId: "request-0004", outcome: "success" });
  });

  it("rejects malformed identifiers and non-object request envelopes", async () => {
    await startServer();
    const badId = await postTool({ ...readRequest, id: "bad" });
    expect(badId.status).toBe(400);
    const notObject = await postTool([]);
    expect(notObject.status).toBe(400);
  });
  it("rejects a repeated request id before it can dispatch twice", async () => {
    const { adapter } = await startServer();
    const first = await postTool(readRequest);
    const replay = await postTool(readRequest);
    expect(first.status).toBe(200);
    expect(replay.status).toBe(409);
    await expect(replay.json()).resolves.toMatchObject({ error: { code: "REQUEST_REPLAY" } });
    expect(adapter.call).toHaveBeenCalledOnce();
  });

  it("rejects an in-flight duplicate request id while the first dispatch is pending", async () => {
    let releaseDispatch!: () => void;
    const dispatchGate = new Promise<void>(resolve => { releaseDispatch = resolve; });
    const adapter = makeAdapter();
    adapter.call.mockImplementation(async () => {
      await dispatchGate;
      return { called: true };
    });
    await startServer({ rustudio: adapter });

    const firstPromise = postTool(readRequest);
    for (let attempt = 0; attempt < 20 && adapter.call.mock.calls.length === 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(adapter.call).toHaveBeenCalledOnce();

    const duplicate = await postTool(readRequest);
    expect(duplicate.status).toBe(409);
    await expect(duplicate.json()).resolves.toMatchObject({
      error: { code: "REQUEST_REPLAY", retryable: false }
    });

    releaseDispatch();
    const first = await firstPromise;
    expect(first.status).toBe(200);
    expect(adapter.call).toHaveBeenCalledOnce();
  });

  it("expires replay-protection entries after ten minutes", async () => {
    let clock = 1_800_000_000_000;
    const { adapter } = await startServer({ now: () => clock });
    const first = await postTool(readRequest);
    clock += 10 * 60_000 + 1;
    const afterExpiry = await postTool(readRequest);
    expect(first.status).toBe(200);
    expect(afterExpiry.status).toBe(200);
    expect(adapter.call).toHaveBeenCalledTimes(2);
  });

  it("returns a bounded editor-unavailable response when capabilities fail", async () => {
    const adapter = makeAdapter();
    adapter.capabilities.mockRejectedValueOnce(new Error("private transport detail"));
    await startServer({ rustudio: adapter });
    const response = await fetch(`${baseUrl}/v1/capabilities`, {
      headers: authHeaders()
    });
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      code: "EDITOR_UNAVAILABLE",
      error: "Rustudio capabilities are temporarily unavailable."
    });
  });

});
