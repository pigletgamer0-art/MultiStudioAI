import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileMcpError, NativeMobileMcpClient } from "./mobile-mcp-client.js";

afterEach(() => vi.unstubAllGlobals());

describe("Native Mobile Studio MCP client", () => {
  it("rejects missing credentials and non-loopback endpoints before network access", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const missing = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", undefined);
    await expect(missing.listTools()).rejects.toMatchObject({ code: "TOKEN_MISSING" });
    const remote = new NativeMobileMcpClient("http://192.168.1.20:44757/mcp", "x".repeat(40));
    await expect(remote.listTools()).rejects.toMatchObject({ code: "NON_LOCAL_ENDPOINT" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects endpoint URLs with embedded credentials, query strings, or alternate paths", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const endpoint of [
      "http://user:pass@127.0.0.1:44757/mcp",
      "http://127.0.0.1:44757/mcp?token=secret",
      "http://127.0.0.1:44757/other"
    ]) {
      const client = new NativeMobileMcpClient(endpoint, "x".repeat(40));
      await expect(client.listTools()).rejects.toMatchObject({ code: "NON_LOCAL_ENDPOINT" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("initializes, sends the initialized notification, and discovers tools", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const requestHeaders: Headers[] = [];
    const fetchMock = vi.fn(async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      requestHeaders.push(new Headers(init?.headers));
      const result = body.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "Mobile Studio", version: "test" } }
        : { tools: [{ name: "get_tree", inputSchema: { type: "object" } }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          ...(body.method === "initialize" ? { "mcp-session-id": "session-test-123" } : {})
        }
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "x".repeat(40));
    const tools = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(["get_tree"]);
    expect(requests.map(request => request.method)).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: `Bearer ${"x".repeat(40)}` });
    expect(requestHeaders[1]?.get("mcp-session-id")).toBe("session-test-123");
    expect(requestHeaders[1]?.get("mcp-protocol-version")).toBe("2025-03-26");
  });

  it("rejects an authentication failure without leaking the token in the error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("unauthorized", { status: 401 })));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "AUTH_REJECTED" });
  });

  it("rejects mismatched JSON-RPC response identifiers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: 999, result: { tools: [] }
    }), { status: 200, headers: { "content-type": "application/json" } })));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "RESPONSE_ID_MISMATCH" });
  });

  it("does not call tools absent from the live advertised catalogue", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const result = body.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "Mobile Studio", version: "test" } }
        : { tools: [{ name: "get_tree" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
        status: 200, headers: { "content-type": "application/json" }
      });
    }));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.callTool("run_luau", { code: "print('no')" })).rejects.toMatchObject({ code: "TOOL_UNSUPPORTED" });
  });
  it("validates arguments against the live advertised tool schema before calling", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      methods.push(String(body.method));
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const result = body.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "Mobile Studio", version: "test" } }
        : body.method === "tools/list"
          ? { tools: [{ name: "get_script", inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } }, additionalProperties: false } }] }
          : { content: [{ type: "text", text: "ok" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.callTool("get_script", { wrong: "Workspace.Script" })).rejects.toMatchObject({ code: "INVALID_TOOL_ARGUMENTS" });
    expect(methods).not.toContain("tools/call");
    await expect(client.callTool("get_script", { path: "Workspace.Script" })).resolves.toEqual([{ type: "text", text: "ok" }]);
    expect(methods).toContain("tools/call");
  });
  it("enforces nested JSON Schema enums, bounds, and composition keywords", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      methods.push(String(body.method));
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      const result = body.method === "initialize"
        ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "Mobile Studio", version: "test" } }
        : body.method === "tools/list"
          ? { tools: [{ name: "bounded", inputSchema: { type: "object", required: ["count", "mode"], properties: { count: { type: "integer", minimum: 1, maximum: 4 }, mode: { anyOf: [{ enum: ["safe"] }, { const: "read-only" }] } }, additionalProperties: false } }] }
          : { content: [{ type: "text", text: "ok" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.callTool("bounded", { count: 9, mode: "safe" })).rejects.toMatchObject({ code: "INVALID_TOOL_ARGUMENTS" });
    await expect(client.callTool("bounded", { count: 2, mode: "unsafe" })).rejects.toMatchObject({ code: "INVALID_TOOL_ARGUMENTS" });
    expect(methods).not.toContain("tools/call");
    await expect(client.callTool("bounded", { count: 2, mode: "safe" })).resolves.toEqual([{ type: "text", text: "ok" }]);
    expect(methods).toContain("tools/call");
  });
  it("blocks write-capable Mobile Studio tools through the read-only API", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.callReadOnlyTool("run_luau", { code: "print(1)" })).rejects.toMatchObject({ code: "READ_ONLY_TOOL_BLOCKED" });
    await expect(client.callReadOnlyTool("set_script", { path: "Workspace.Script", source: "" })).rejects.toMatchObject({ code: "READ_ONLY_TOOL_BLOCKED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("rejects malformed JSON-RPC envelopes and missing results", async () => {
    const responses = [
      { jsonrpc: "1.0", id: 1, result: { tools: [] } },
      { jsonrpc: "2.0", id: 1 },
      { jsonrpc: "2.0", id: 1, error: { code: "bad", message: 42 } }
    ];
    for (const payload of responses) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(payload), {
        status: 200, headers: { "content-type": "application/json" }
      })));
      const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
      await expect(client.listTools()).rejects.toBeInstanceOf(MobileMcpError);
      vi.unstubAllGlobals();
    }
  });

  it("rejects invalid JSON response bodies", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{not-json", {
      status: 200, headers: { "content-type": "application/json" }
    })));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "INVALID_JSON_RESPONSE" });
  });

  it("does not mark a session initialized when the server negotiates an unsupported protocol", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      methods.push(String(body.method));
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: body.id,
        result: {
          protocolVersion: "2099-01-01",
          capabilities: {},
          serverInfo: { name: "Mobile Studio", version: "test" }
        }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "INCOMPATIBLE_PROTOCOL" });
    expect(methods).toEqual(["initialize"]);
  });

  it("clears an expired server session so a later request can initialize again", async () => {
    let listAttempts = 0;
    let sessionNumber = 0;
    const methods: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      methods.push(String(body.method));
      if (body.method === "initialize") {
        sessionNumber += 1;
        return new Response(JSON.stringify({
          jsonrpc: "2.0", id: body.id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            serverInfo: { name: "Mobile Studio", version: "test" }
          }
        }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": `session-${sessionNumber}`
          }
        });
      }
      if (body.method === "notifications/initialized") return new Response(null, { status: 202 });
      listAttempts += 1;
      if (listAttempts === 1) return new Response("expired", { status: 404 });
      return new Response(JSON.stringify({
        jsonrpc: "2.0", id: body.id,
        result: { tools: [{ name: "get_tree" }] }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "s".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "SESSION_EXPIRED", retryable: true });
    const tools = await client.listTools();
    expect(tools.map(tool => tool.name)).toEqual(["get_tree"]);
    expect(methods).toEqual([
      "initialize", "notifications/initialized", "tools/list",
      "initialize", "notifications/initialized", "tools/list"
    ]);
  });

  it("does not follow HTTP redirects when sending the bearer token", async () => {
    const fetchMock = vi.fn(async (_url: URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return new Response("redirect", { status: 302, headers: { location: "http://127.0.0.1:44758/collect" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "r".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "HTTP_ERROR" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects lookalike JSON media types instead of accepting substring matches", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: "2.0", id: 1, result: { tools: [] }
    }), { status: 200, headers: { "content-type": "application/jsonp" } })));
    const client = new NativeMobileMcpClient("http://127.0.0.1:44757/mcp", "r".repeat(40));
    await expect(client.listTools()).rejects.toMatchObject({ code: "UNSUPPORTED_RESPONSE" });
  });

});
