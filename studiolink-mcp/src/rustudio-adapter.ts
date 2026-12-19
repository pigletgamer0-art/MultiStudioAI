import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { EditorCapabilities, ToolName } from "./contracts.js";

export type RustudioToolInvoker = (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<{ isError?: boolean; content: unknown[] }>;

export function rustudioToolTimeoutMs(value = process.env.RUSTUDIO_MCP_TOOL_TIMEOUT_MS): number {
  if (value === undefined || value.trim() === "") return 30_000;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1_000 && parsed <= 300_000 ? parsed : 30_000;
}

export async function createScriptWithRollback(
  path: string,
  className: unknown,
  source: unknown,
  supportsDelete: boolean,
  invoke: RustudioToolInvoker,
  signal?: AbortSignal
): Promise<unknown[]> {
  const separator = path.lastIndexOf(".");
  const parent = separator < 0 ? "ServerScriptService" : path.slice(0, separator);
  const name = path.slice(separator + 1);
  const resolvedPath = separator < 0 ? `${parent}.${name}` : path;
  const created = await invoke("create_instance", { parent, class: className, name }, signal);
  if (created.isError) throw new Error("Rustudio could not create the script instance.");

  let sourceResult: { isError?: boolean; content: unknown[] };
  try {
    sourceResult = await invoke("set_source", { path: resolvedPath, source }, signal);
    if (sourceResult.isError) throw new Error("Rustudio rejected the script source.");
  } catch (error) {
    const cause = error instanceof Error ? error.message : "unknown source error";
    const timeout = error instanceof Error && /timeout|timed out/i.test(`${error.name} ${error.message}`);
    if (signal?.aborted || timeout) {
      throw new Error(`The source assignment for "${resolvedPath}" timed out. Its final editor-side state is unknown; automatic rollback was skipped to avoid racing a request that may still be completing. Inspect the project tree before retrying. Cause: ${cause}`);
    }
    if (!supportsDelete) {
      throw new Error(`Script instance "${resolvedPath}" was created, but assigning its source failed; automatic rollback is unavailable because Rustudio does not expose delete_instances. Cause: ${cause}`);
    }
    try {
      const rollback = await invoke("delete_instances", { paths: [resolvedPath] });
      if (rollback.isError) throw new Error("Rustudio rejected the rollback request.");
    } catch (rollbackError) {
      const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : "unknown rollback error";
      throw new Error(`Assigning source to "${resolvedPath}" failed (${cause}) and rollback also failed (${rollbackMessage}). Inspect the project tree before retrying.`);
    }
    throw new Error(`Assigning source to "${resolvedPath}" failed; the newly created instance was removed. Cause: ${cause}`);
  }
  return [...created.content, ...sourceResult.content];
}

export const RUSTUDIO_TOOL_MAP: Record<ToolName, string[]> = {
  get_project: ["session_info"], get_objects: ["get_tree"], create_part: ["create_instance"],
  create_script: ["create_instance", "set_source"], edit_script: ["set_source"],
  run_project: ["play", "stop"], get_errors: ["read_output"], get_screenshot: ["screenshot"],
  create_model: ["create_instance"], modify_lighting: ["set_properties"], create_gui: ["create_instance"]
};

const TOOL_GROUP: Record<ToolName, string> = {
  get_project: "read", get_objects: "read", create_part: "edit", create_script: "edit",
  edit_script: "edit", run_project: "play", get_errors: "read", get_screenshot: "read",
  create_model: "edit", modify_lighting: "edit", create_gui: "edit"
};

export function filterRustudioToolsByGroups(tools: ToolName[], groups: string[]): ToolName[] {
  const enabled = new Set(groups);
  return tools.filter(tool => enabled.has(TOOL_GROUP[tool]));
}

export function mapGetObjectsArguments(args: { path?: string | undefined; depth: number; limit: number; offset: number }): Record<string, unknown> {
  return { path: args.path ?? "game", depth: args.depth, limit: args.limit, offset: args.offset };
}

export function mapModifyLightingArguments(properties: unknown): Record<string, unknown> {
  return { path: "game.Lighting", properties };
}

function parseSessionGroups(content: unknown): string[] | undefined {
  if (!Array.isArray(content)) return undefined;
  const textBlock = content.find(item => !!item && typeof item === "object" && "type" in item && item.type === "text" && "text" in item);
  if (!textBlock || typeof textBlock !== "object" || !("text" in textBlock) || typeof textBlock.text !== "string") return undefined;
  try {
    const parsed = JSON.parse(textBlock.text) as { mcp?: { groups?: unknown } };
    return Array.isArray(parsed.mcp?.groups) && parsed.mcp.groups.every(group => typeof group === "string")
      ? parsed.mcp.groups
      : undefined;
  } catch { return undefined; }
}

export class RustudioAdapter {
  constructor(private readonly createClient: () => Client = () => new Client({ name: "studiolink-rustudio-adapter", version: "0.1.0" })) {}

  private client: Client | undefined;
  private connected = false;
  private connecting: Promise<void> | undefined;
  private closing = false;
  private closePromise: Promise<void> | undefined;
  private activeOperations = 0;
  private readonly drainWaiters: (() => void)[] = [];

  private beginOperation(): () => void {
    if (this.closing) throw new Error("Rustudio adapter is shutting down.");
    this.activeOperations += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeOperations -= 1;
      if (this.activeOperations === 0) {
        for (const resolve of this.drainWaiters.splice(0)) resolve();
      }
    };
  }

  async connect(): Promise<void> {
    if (this.closing) throw new Error("Rustudio adapter is shutting down.");
    if (this.connected) return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const endpoint = new URL(process.env.RUSTUDIO_MCP_URL ?? "http://127.0.0.1:44755/mcp");
      if (endpoint.protocol !== "http:" ||
          !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) ||
          endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw new Error("Rustudio MCP must use an HTTP loopback URL without embedded credentials, query parameters, or fragments.");
      }
      const headers: Record<string, string> = {};
      const token = process.env.RUSTUDIO_MCP_TOKEN;
      if (token) headers.authorization = `Bearer ${token}`;
      const client = this.createClient();
      const transport = new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers, redirect: "error" }
      });
      try {
        await client.connect(transport);
        this.client = client;
        this.connected = true;
      } catch (error) {
        try { await client.close(); } catch { /* dispose partially initialized transport */ }
        throw error;
      }
    })();
    try { await this.connecting; } finally { this.connecting = undefined; }
  }

  async capabilities(): Promise<EditorCapabilities> {
    if (!this.connected) {
      try { await this.connect(); } catch { /* report disconnected honestly */ }
    }
    if (!this.connected || !this.client) return { editor: "rustudio", version: "unknown", connected: false, tools: [] };
    const release = this.beginOperation();
    const client = this.client;
    try {
      const { tools } = await client.listTools();
      const names = new Set(tools.map(item => item.name));
      const supported = (Object.entries(RUSTUDIO_TOOL_MAP) as [ToolName, string[]][])
        .filter(([, required]) => required.every(name => names.has(name))).map(([name]) => name);
      let toolGroups: string[] | undefined;
      try {
        const session = await client.callTool({ name: "session_info", arguments: {} });
        if (!session.isError) toolGroups = parseSessionGroups(session.content);
      } catch {
        // A transport exception means the session is no longer trustworthy.
        // Do not report stale capabilities or leave a dead client installed.
        await this.discardConnection(client);
        return { editor: "rustudio", version: "unknown", connected: false, tools: [] };
      }
      return {
        editor: "rustudio", version: "detected", connected: true, platform: "unknown",
        tools: toolGroups ? filterRustudioToolsByGroups(supported, toolGroups) : supported,
        ...(toolGroups ? { toolGroups, groupsKnown: true } : { groupsKnown: false })
      };
    } catch {
      await this.discardConnection(client);
      return { editor: "rustudio", version: "unknown", connected: false, tools: [] };
    } finally {
      release();
    }
  }

  private async discardConnection(client: Client | undefined): Promise<void> {
    if (!client) return;
    if (this.client === client) {
      this.client = undefined;
      this.connected = false;
    }
    try {
      await client.close();
    } catch {
      // A failed transport may already be closed; the next operation reconnects.
    }
  }

  private async callMcpTool(
    client: Client,
    name: string,
    arguments_: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Awaited<ReturnType<Client["callTool"]>>> {
    try {
      return await client.callTool(
        { name, arguments: arguments_ },
        { timeout: rustudioToolTimeoutMs(), ...(signal ? { signal } : {}) }
      );
    } catch (error) {
      if (!signal?.aborted) await this.discardConnection(client);
      throw error;
    }
  }

  async call(tool: ToolName, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!this.connected || !this.client) await this.connect();
    if (!this.client) throw new Error("Rustudio MCP connection is not ready.");
    const release = this.beginOperation();
    const client = this.client;
    try {
    if (tool === "create_script") {
      let tools: Awaited<ReturnType<Client["listTools"]>>["tools"];
      try {
        ({ tools } = await client.listTools());
      } catch (error) {
        await this.discardConnection(client);
        throw error;
      }
      const available = new Set(tools.map(item => item.name));
      return createScriptWithRollback(
        String(args.path),
        args.className,
        args.source,
        available.has("delete_instances"),
        async (name, arguments_, operationSignal) => {
          const result = await this.callMcpTool(client, name, arguments_, operationSignal);
          return { ...(result.isError === undefined ? {} : { isError: result.isError }), content: result.content };
        },
        signal
      );
    }
    const mapped = this.mapArguments(tool, args);
    const calls = mapped.calls ?? [{ name: RUSTUDIO_TOOL_MAP[tool][0]!, arguments: mapped.arguments }];
    const results: unknown[] = [];
    for (const call of calls) {
      const result = await this.callMcpTool(client, call.name, call.arguments, signal);
      if (result.isError) throw new Error(result.content.map(item => "text" in item ? item.text : "").join("\n") || `Rustudio tool ${call.name} failed`);
      results.push(...result.content);
    }
    return results;
    } finally {
      release();
    }
  }

  private mapArguments(tool: ToolName, args: Record<string, unknown>): { arguments: Record<string, unknown>; calls?: { name: string; arguments: Record<string, unknown> }[] } {
    switch (tool) {
      case "get_project": return { arguments: {} };
      case "get_objects": return { arguments: mapGetObjectsArguments({ path: args.path as string | undefined, depth: Number(args.depth ?? 4), limit: Number(args.limit ?? 200), offset: Number(args.offset ?? 0) }) };
      case "create_part": {
        const properties: Record<string, unknown> = { Position: args.position, Size: args.size, Anchored: args.anchored };
        if (args.color) properties.Color = args.color;
        if (args.shape) properties.Shape = args.shape;
        return { arguments: { parent: "Workspace", class: "Part", name: args.name ?? "Part", properties } };
      }
      case "create_script": {
        const path = String(args.path);
        return { arguments: {}, calls: [
          { name: "create_instance", arguments: { parent: this.parentOf(path), class: args.className, name: this.nameOf(path) } },
          { name: "set_source", arguments: { path, source: args.source } }
        ] };
      }
      case "edit_script": return { arguments: { path: args.path, source: args.source } };
      case "run_project": return args.mode === "stop"
        ? { arguments: {}, calls: [{ name: "stop", arguments: {} }] }
        : { arguments: { mode: args.mode } };
      case "get_errors": return { arguments: { levels: ["error"], limit: args.limit ?? 50 } };
      case "get_screenshot": return { arguments: {} };
      case "create_model": return { arguments: { parent: args.parentPath ?? "Workspace", class: "Model", name: args.name } };
      case "modify_lighting": return { arguments: mapModifyLightingArguments(args.properties) };
      case "create_gui": return { arguments: { parent: args.parentPath ?? "StarterGui", class: args.className, name: args.name } };
    }
  }

  private parentOf(path: string): string { const index = path.lastIndexOf("."); return index < 0 ? "ServerScriptService" : path.slice(0, index); }
  private nameOf(path: string): string { return path.slice(path.lastIndexOf(".") + 1); }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = this.finishClose();
    return this.closePromise;
  }

  private async finishClose(): Promise<void> {
    const pendingConnection = this.connecting;
    if (pendingConnection) {
      try { await pendingConnection; } catch { /* failed connection is already disposed */ }
    }
    if (this.activeOperations > 0) {
      await new Promise<void>(resolve => this.drainWaiters.push(resolve));
    }
    const client = this.client;
    this.client = undefined;
    this.connected = false;
    if (client) await client.close();
  }
}
