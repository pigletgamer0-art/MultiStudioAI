import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { isJsonContentType } from "./http-policy.js";
import { isArgumentsObject, isValidRequestId } from "./request-policy.js";
import { appendAuditRecord } from "./audit-log.js";
import { dispatchWithRequiredAudit } from "./write-dispatch.js";
import { resolve } from "node:path";
import { RustudioAdapter } from "./rustudio-adapter.js";
import { confirmOperation } from "./approval.js";
import { EditorIdSchema, ToolNameSchema, ToolSchemas, ReadOnlyTools, type EditorCapabilities, type EditorId, type ToolName } from "./contracts.js";

const HOST = "127.0.0.1";
const PORT = Number(process.env.STUDIOLINK_BRIDGE_PORT ?? 44756);
const configuredToken = process.env.STUDIOLINK_BRIDGE_TOKEN;
if (!configuredToken || configuredToken.length < 32) {
  throw new Error("STUDIOLINK_BRIDGE_TOKEN es obligatorio y debe tener al menos 32 caracteres.");
}
if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) throw new Error("STUDIOLINK_BRIDGE_PORT debe estar entre 1024 y 65535.");
const TOKEN: string = configuredToken;
const AUDIT_PATH = resolve(process.env.STUDIOLINK_AUDIT_PATH ?? ".studiolink-audit.jsonl");
const RATE_LIMIT = Number(process.env.STUDIOLINK_RATE_LIMIT_PER_MINUTE ?? 60);
if (!Number.isInteger(RATE_LIMIT) || RATE_LIMIT < 1 || RATE_LIMIT > 600) throw new Error("STUDIOLINK_RATE_LIMIT_PER_MINUTE debe estar entre 1 y 600.");

const rustudio = new RustudioAdapter();
const mobileCapabilities: EditorCapabilities = {
  editor: "mobile-studio", version: "not-integrated", connected: false, platform: "android", tools: []
};
const requestsByClient = new Map<string, number[]>();

function authorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization ?? "";
  const supplied = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function send(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
}
async function audit(event: Record<string, unknown>): Promise<void> {
  try { await appendAuditRecord(AUDIT_PATH, event); }
  catch (error) { console.error("[StudioLink Audit] No se pudo escribir el registro:", error instanceof Error ? error.message : "unknown error"); }
}

// A write operation must never reach the editor unless its approval is durably
// recorded first. Unlike the best-effort outcome log, this preflight is fail-closed.
async function auditRequired(event: Record<string, unknown>): Promise<void> {
  await appendAuditRecord(AUDIT_PATH, event);
}
function rateAllowed(client: string): boolean {
  const now = Date.now();
  const recent = (requestsByClient.get(client) ?? []).filter(timestamp => now - timestamp < 60_000);
  if (recent.length >= RATE_LIMIT) { requestsByClient.set(client, recent); return false; }
  recent.push(now);
  requestsByClient.set(client, recent);
  return true;
}
async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 256 * 1024) throw new Error("Request body exceeds 256 KiB.");
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("Request body must be valid JSON."); }
}
const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  if (!authorized(req)) return send(res, 401, { code: "UNAUTHORIZED", error: "Missing or invalid Bridge token" });
  const clientKey = "loopback-client";
  if (!rateAllowed(clientKey)) return send(res, 429, { code: "RATE_LIMITED", error: "Too many requests; retry after one minute." });
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, service: "studiolink-bridge", version: "0.1.0" });
  if (req.method === "GET" && url.pathname === "/v1/capabilities") {
    return send(res, 200, { protocolVersion: "0.1", editors: [await rustudio.capabilities(), mobileCapabilities] });
  }
  if (req.method === "POST" && url.pathname === "/v1/tools/call") {
    if (!isJsonContentType(req.headers["content-type"])) return send(res, 415, { code: "UNSUPPORTED_MEDIA_TYPE", error: "Content-Type must be application/json." });
    let requestId = "unknown";
    let editor: EditorId | undefined;
    let tool: ToolName | undefined;
    const startedAt = Date.now();
    try {
      const parsedBody = await readBody(req);
      if (!isArgumentsObject(parsedBody)) return send(res, 400, { code: "INVALID_REQUEST", error: "Request body must be a JSON object." });
      const body = parsedBody as { id?: unknown; editor?: unknown; tool?: unknown; arguments?: unknown };
      if (!isValidRequestId(body.id)) return send(res, 400, { code: "INVALID_REQUEST_ID", error: "id must be an 8-64 character request identifier." });
      requestId = body.id;
      editor = EditorIdSchema.parse(body.editor);
      const parsedTool = ToolNameSchema.parse(body.tool);
      tool = parsedTool;
      if (!isArgumentsObject(body.arguments)) return send(res, 400, { code: "INVALID_ARGUMENTS", error: "arguments must be an object." });
      const validated = ToolSchemas[parsedTool].parse({ ...body.arguments, editor });
      if (editor !== "rustudio") {
        await audit({ requestId, editor, tool, outcome: "rejected", code: "EDITOR_DISCONNECTED", durationMs: Date.now() - startedAt });
        return send(res, 409, { id: requestId, ok: false, error: { code: "EDITOR_DISCONNECTED", message: "Mobile Studio Adapter is not implemented or connected.", retryable: false }, completedAt: new Date().toISOString() });
      }
      if (!ReadOnlyTools.has(parsedTool) && !(await confirmOperation(parsedTool, validated as Record<string, unknown>))) {
        await audit({ requestId, editor, tool, outcome: "denied", code: "USER_DENIED", durationMs: Date.now() - startedAt });
        return send(res, 403, { id: requestId, ok: false, error: { code: "USER_DENIED", message: "La operación no fue aprobada en la terminal local.", retryable: false }, completedAt: new Date().toISOString() });
      }
      if (res.destroyed) return;
      const data = await dispatchWithRequiredAudit(
        ReadOnlyTools.has(parsedTool),
        () => auditRequired({ requestId, editor, tool: parsedTool, outcome: "approved-dispatch", durationMs: Date.now() - startedAt }),
        () => rustudio.call(parsedTool, validated as Record<string, unknown>)
      );
      await audit({ requestId, editor, tool, outcome: "success", durationMs: Date.now() - startedAt });
      return send(res, 200, { id: requestId, ok: true, data, completedAt: new Date().toISOString() });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown adapter error";
      const validationError = error && typeof error === "object" && "issues" in error;
      const status = validationError || message.includes("valid JSON") ? 400 : message.includes("256 KiB") ? 413 : 502;
      const code = validationError ? "INVALID_ARGUMENTS" : status === 400 ? "INVALID_JSON" : "EDITOR_ERROR";
      await audit({ requestId, editor, tool, outcome: "error", code, durationMs: Date.now() - startedAt });
      return send(res, status, { id: requestId, ok: false, error: { code, message: status === 400 ? "Request validation failed." : message, retryable: status === 502 }, completedAt: new Date().toISOString() });
    }
  }
  return send(res, 404, { code: "NOT_FOUND", error: "Unknown endpoint" });
});

// Bound HTTP connection lifetimes to reduce resource exhaustion from stalled clients.
server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.maxRequestsPerSocket = 100;

server.listen(PORT, HOST, () => {
  console.error(`[StudioLink Bridge] listening on http://${HOST}:${PORT}`);
  void rustudio.connect().catch(error => console.error("[Rustudio Adapter]", error));
});
async function shutdown() {
  await rustudio.close();
  server.close(() => process.exit(0));
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
