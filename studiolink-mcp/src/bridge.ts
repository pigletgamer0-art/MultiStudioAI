import { randomUUID } from "node:crypto";
import type { BridgeRequest, BridgeResponse, EditorCapabilities, EditorId, ToolName } from "./contracts.js";

const BRIDGE_URL = process.env.STUDIOLINK_BRIDGE_URL ?? "http://127.0.0.1:44756";
const BRIDGE_TOKEN = process.env.STUDIOLINK_BRIDGE_TOKEN;

export class BridgeError extends Error {
  constructor(message: string, public readonly code: string, public readonly retryable = false) {
    super(message);
    this.name = "BridgeError";
  }
}

function bridgeBaseUrl(): URL {
  if (!BRIDGE_TOKEN || BRIDGE_TOKEN.length < 32) {
    throw new BridgeError("Configura STUDIOLINK_BRIDGE_TOKEN con al menos 32 caracteres en el proceso MCP.", "BRIDGE_TOKEN_MISSING");
  }
  const url = new URL(BRIDGE_URL);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new BridgeError("El Bridge inicial solo admite HTTP en loopback. No lo expongas en una red pública.", "BRIDGE_URL_NOT_LOCAL");
  }
  return url;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const base = bridgeBaseUrl();
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  headers.set("authorization", `Bearer ${BRIDGE_TOKEN}`);
  if (init.body) headers.set("content-type", "application/json");
  let response: Response;
  try {
    response = await fetch(new URL(path, base), { ...init, headers, signal: AbortSignal.timeout(path === "/v1/tools/call" ? 125_000 : 8_000) });
  } catch {
    throw new BridgeError("Studio Bridge no responde. Inicia el agente local y comprueba su estado.", "BRIDGE_UNAVAILABLE", true);
  }
  const body = await response.json().catch(() => null) as { error?: string; code?: string } | null;
  if (!response.ok) throw new BridgeError(body?.error ?? `Bridge respondió HTTP ${response.status}`, body?.code ?? "BRIDGE_HTTP_ERROR", response.status >= 500);
  return body as T;
}

export async function getCapabilities(editor: EditorId): Promise<EditorCapabilities> {
  const result = await request<{ editors: EditorCapabilities[] }>("/v1/capabilities");
  return result.editors.find(item => item.editor === editor) ?? { editor, version: "unknown", connected: false, tools: [] };
}

export async function callEditorTool(editor: EditorId, tool: ToolName, args: Record<string, unknown>): Promise<unknown> {
  const capability = await getCapabilities(editor);
  if (!capability.connected) throw new BridgeError(`${editor} no está conectado.`, "EDITOR_DISCONNECTED", true);
  if (!capability.tools.includes(tool)) throw new BridgeError(`La herramienta ${tool} no está disponible en ${editor}.`, "TOOL_UNSUPPORTED");
  const payload: BridgeRequest = { id: randomUUID(), type: "tool.call", editor, tool, arguments: args, requestedAt: new Date().toISOString() };
  const result = await request<BridgeResponse>("/v1/tools/call", { method: "POST", body: JSON.stringify(payload) });
  if (!result.ok) throw new BridgeError(result.error?.message ?? "El editor rechazó la operación.", result.error?.code ?? "EDITOR_ERROR", result.error?.retryable ?? false);
  return result.data;
}
