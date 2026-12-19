import { describe, expect, it, vi } from "vitest";
import { createScriptWithRollback, filterRustudioToolsByGroups, mapGetObjectsArguments, mapModifyLightingArguments, RUSTUDIO_TOOL_MAP, RustudioAdapter, rustudioToolTimeoutMs } from "./rustudio-adapter.js";
import type { Client } from "@modelcontextprotocol/client";

describe("Rustudio MCP request timeout", () => {
  it("uses a bounded default and accepts only safe configured values", () => {
    expect(rustudioToolTimeoutMs(undefined)).toBe(30_000);
    expect(rustudioToolTimeoutMs("45000")).toBe(45_000);
    expect(rustudioToolTimeoutMs("999")).toBe(30_000);
    expect(rustudioToolTimeoutMs("not-a-number")).toBe(30_000);
    expect(rustudioToolTimeoutMs("600000")).toBe(30_000);
  });
});

describe("Rustudio MCP compatibility map", () => {
  it("maps the eleven StudioLink operations to Rustudio's documented MCP tools", () => {
    expect(RUSTUDIO_TOOL_MAP).toMatchObject({
      get_project: ["session_info"],
      get_objects: ["get_tree"],
      create_part: ["create_instance"],
      create_script: ["create_instance", "set_source"],
      edit_script: ["set_source"],
      run_project: ["play", "stop"],
      get_errors: ["read_output"],
      get_screenshot: ["screenshot"],
      create_model: ["create_instance"],
      modify_lighting: ["set_properties"],
      create_gui: ["create_instance"]
    });
  });

  it("filters operations by Rustudio's enabled tool groups", () => {
    const all = Object.keys(RUSTUDIO_TOOL_MAP) as (keyof typeof RUSTUDIO_TOOL_MAP)[];
    expect(filterRustudioToolsByGroups(all, ["read"])).toEqual([
      "get_project", "get_objects", "get_errors", "get_screenshot"
    ]);
    expect(filterRustudioToolsByGroups(all, ["edit"])).toEqual([
      "create_part", "create_script", "edit_script", "create_model", "modify_lighting", "create_gui"
    ]);
    expect(filterRustudioToolsByGroups(all, ["play"])).toEqual(["run_project"]);
  });
});

describe("createScriptWithRollback", () => {
  it("removes the newly created script if source assignment fails", async () => {
    const invoke = vi.fn(async (name: string) => {
      if (name === "set_source") throw new Error("source rejected");
      return { content: [], isError: false };
    });
    await expect(createScriptWithRollback(
      "ServerScriptService.TestScript", "Script", "print('test')", true, invoke
    )).rejects.toThrow(/newly created instance was removed/);
    expect(invoke).toHaveBeenNthCalledWith(1, "create_instance", {
      parent: "ServerScriptService", class: "Script", name: "TestScript"
    }, undefined);
    expect(invoke).toHaveBeenNthCalledWith(3, "delete_instances", {
      paths: ["ServerScriptService.TestScript"]
    });
  });


  it("normalizes a bare script name to ServerScriptService for source and rollback", async () => {
    const invoke = vi.fn(async (name: string) => {
      if (name === "set_source") throw new Error("source rejected");
      return { content: [], isError: false };
    });
    await expect(createScriptWithRollback(
      "QuickScript", "Script", "print('test')", true, invoke
    )).rejects.toThrow(/newly created instance was removed/);
    expect(invoke).toHaveBeenNthCalledWith(2, "set_source", {
      path: "ServerScriptService.QuickScript", source: "print('test')"
    }, undefined);
    expect(invoke).toHaveBeenNthCalledWith(3, "delete_instances", {
      paths: ["ServerScriptService.QuickScript"]
    });
  });

  it("does not race rollback against a source assignment that timed out", async () => {
    const invoke = vi.fn(async (name: string) => {
      if (name === "set_source") {
        const error = new Error("Request timed out");
        error.name = "TimeoutError";
        throw error;
      }
      return { content: [], isError: false };
    });
    await expect(createScriptWithRollback(
      "Workspace.Model.Script", "Script", "print('test')", true, invoke
    )).rejects.toThrow(/final editor-side state is unknown; automatic rollback was skipped/);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).not.toHaveBeenCalledWith("delete_instances", expect.anything());
  });

  it("reports when rollback is unavailable instead of claiming cleanup", async () => {
    const invoke = vi.fn(async (name: string) => {
      if (name === "set_source") throw new Error("source rejected");
      return { content: [], isError: false };
    });
    await expect(createScriptWithRollback(
      "Workspace.Model.Script", "Script", "", false, invoke
    )).rejects.toThrow(/automatic rollback is unavailable/);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("reports both source and rollback failures", async () => {
    const invoke = vi.fn(async (name: string) => {
      if (name === "set_source") throw new Error("source rejected");
      if (name === "delete_instances") return { content: [], isError: true };
      return { content: [], isError: false };
    });
    await expect(createScriptWithRollback(
      "Workspace.Model.Script", "Script", "", true, invoke
    )).rejects.toThrow(/rollback also failed/);
  });
});


describe("get_objects pagination mapping", () => {
  it("forwards path, depth, limit and offset to Rustudio get_tree", () => {
    expect(mapGetObjectsArguments({ path: "Workspace", depth: 6, limit: 500, offset: 200 })).toEqual({
      path: "Workspace", depth: 6, limit: 500, offset: 200
    });
  });

  it("uses the DataModel root when no path is supplied", () => {
    expect(mapGetObjectsArguments({ depth: 4, limit: 200, offset: 0 })).toEqual({
      path: "game", depth: 4, limit: 200, offset: 0
    });
  });
});


describe("modify_lighting argument mapping", () => {
  it("targets the Lighting service from the DataModel root", () => {
    expect(mapModifyLightingArguments({ Brightness: 2 })).toEqual({
      path: "game.Lighting", properties: { Brightness: 2 }
    });
  });
});


describe("RustudioAdapter connection recovery", () => {
  it("rejects remote endpoints before creating a client or sending credentials", async () => {
    vi.stubEnv("RUSTUDIO_MCP_URL", "http://example.com/mcp");
    const createClient = vi.fn();
    const adapter = new RustudioAdapter(createClient as never);
    try {
      await expect(adapter.connect()).rejects.toThrow(/HTTP loopback URL/);
      expect(createClient).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reports disconnected and disposes the client when the session probe loses transport", async () => {
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      listTools: vi.fn().mockResolvedValue({ tools: [{ name: "session_info" }, { name: "get_tree" }] }),
      callTool: vi.fn().mockRejectedValue(new Error("transport disconnected"))
    } as unknown as Client;
    const adapter = new RustudioAdapter(() => client);

    await expect(adapter.capabilities()).resolves.toMatchObject({
      editor: "rustudio", connected: false, tools: []
    });
    expect(client.close).toHaveBeenCalledTimes(1);
    await adapter.close();
  });

  it("shares one in-flight connection across concurrent operations", async () => {
    let finishConnect!: () => void;
    const connectGate = new Promise<void>(resolve => { finishConnect = resolve; });
    const callTool = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
    const client = {
      connect: vi.fn(() => connectGate),
      close: vi.fn().mockResolvedValue(undefined),
      callTool
    } as unknown as Client;
    const createClient = vi.fn(() => client);
    const adapter = new RustudioAdapter(createClient);

    const first = adapter.call("get_errors", {});
    const second = adapter.call("get_errors", {});
    await Promise.resolve();
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(client.connect).toHaveBeenCalledTimes(1);

    finishConnect();
    await expect(Promise.all([first, second])).resolves.toEqual([
      [{ type: "text", text: "ok" }],
      [{ type: "text", text: "ok" }]
    ]);
    expect(callTool).toHaveBeenCalledTimes(2);
    await adapter.close();
  });

  it("waits for an active operation before closing the MCP client", async () => {
    let finishCall!: (value: { content: { type: "text"; text: string }[] }) => void;
    const callGate = new Promise<{ content: { type: "text"; text: string }[] }>(resolve => {
      finishCall = resolve;
    });
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      callTool: vi.fn(() => callGate)
    } as unknown as Client;
    const adapter = new RustudioAdapter(() => client);

    const operation = adapter.call("get_errors", {});
    await vi.waitFor(() => expect(client.callTool).toHaveBeenCalledTimes(1));
    const closing = adapter.close();

    expect(client.close).not.toHaveBeenCalled();
    await expect(adapter.call("get_errors", {})).rejects.toThrow(/shutting down/);

    finishCall({ content: [{ type: "text", text: "completed" }] });
    await expect(operation).resolves.toEqual([{ type: "text", text: "completed" }]);
    await closing;
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it("passes AbortSignal to MCP requests and keeps the session after caller cancellation", async () => {
    let rejectCall!: (reason: Error) => void;
    const pending = new Promise<{ content: { type: "text"; text: string }[] }>((_resolve, reject) => {
      rejectCall = reject;
    });
    let receivedSignal: AbortSignal | undefined;
    const client = {
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      callTool: vi.fn((_params: unknown, options: { signal?: AbortSignal }) => {
        receivedSignal = options.signal;
        options.signal?.addEventListener("abort", () => rejectCall(new Error("Request cancelled")), { once: true });
        return pending;
      })
    } as unknown as Client;
    const adapter = new RustudioAdapter(() => client);
    const controller = new AbortController();
    const operation = adapter.call("get_errors", {}, controller.signal);
    await vi.waitFor(() => expect(receivedSignal).toBe(controller.signal));

    controller.abort();
    await expect(operation).rejects.toThrow("Request cancelled");
    expect(client.close).not.toHaveBeenCalled();
    await adapter.close();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("discards a failed MCP session and reconnects on the next operation", async () => {
    const firstCall = vi.fn().mockRejectedValueOnce(new Error("transport disconnected"));
    const secondCall = vi.fn().mockResolvedValue({ content: [{ type: "text", text: "recovered" }] });
    const makeClient = (callTool: typeof firstCall) => ({
      connect: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      callTool
    }) as unknown as Client;
    const clients = [makeClient(firstCall), makeClient(secondCall)];
    const createClient = vi.fn(() => clients.shift()!);
    const adapter = new RustudioAdapter(createClient);

    await expect(adapter.call("get_errors", {})).rejects.toThrow("transport disconnected");
    const result = await adapter.call("get_errors", {});

    expect(createClient).toHaveBeenCalledTimes(2);
    expect(secondCall).toHaveBeenCalledWith({ name: "read_output", arguments: { levels: ["error"], limit: 50 } }, { timeout: 30_000 });
    expect(result).toEqual([{ type: "text", text: "recovered" }]);
    await adapter.close();
  });
});
