import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isJsonContentType } from "./http-policy.js";
import { isArgumentsObject, isValidRequestId } from "./request-policy.js";
import { appendAuditRecord, type AuditEvent } from "./audit-log.js";
import { dispatchWithRequiredAudit } from "./write-dispatch.js";
import { RustudioAdapter } from "./rustudio-adapter.js";
import { confirmOperation } from "./approval.js";
import { EditorIdSchema, ToolNameSchema, ToolSchemas, ReadOnlyTools, type EditorCapabilities, type EditorId, type ToolName } from "./contracts.js";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 256 * 1024;
const REQUEST_ID_TTL_MS = 10 * 60_000;
const MAX_TRACKED_REQUEST_IDS = 10_000;
const mobileCapabilities: EditorCapabilities = {
  editor: "mobile-studio", version: "not-integrated", connected: false, platform: "android", tools: []
};

type BridgeAdapter = Pick<RustudioAdapter, "capabilities" | "call" | "connect" | "close">;
type AuditWriter = (path: string, event: AuditEvent) => Promise<void>;
type ApprovalHandler = typeof confirmOperation;

export interface BridgeServerOptions {
  token: string;
  auditPath: string;
  rateLimit: number;
  rustudio: BridgeAdapter;
  appendAuditRecord?: AuditWriter;
  confirmOperation?: ApprovalHandler;
  now?: () => number;
}

function authorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? "";
  const supplied = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function send(res: ServerResponse, status: number, value: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request body exceeds 256 KiB.");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

/**
 * Build an isolated loopback Bridge server. Importing this module has no
 * network, filesystem, signal-handler, or editor-connection side effects.
 */
export function createBridgeServer(options: BridgeServerOptions): Server {
  if (!options.token || options.token.length < 32) {
    throw new Error("Bridge token must contain at least 32 characters.");
  }
  if (!options.auditPath) throw new Error("Bridge auditPath is required.");
  if (!Number.isInteger(options.rateLimit) || options.rateLimit < 1 || options.rateLimit > 600) {
    throw new Error("Bridge rateLimit must be between 1 and 600.");
  }

  const writeAudit = options.appendAuditRecord ?? appendAuditRecord;
  const approve = options.confirmOperation ?? confirmOperation;
  const now = options.now ?? Date.now;
  const requestsByClient = new Map<string, number[]>();
  const trackedRequestIds = new Map<string, number>();

  async function audit(event: Record<string, unknown>): Promise<void> {
    try {
      await writeAudit(options.auditPath, event);
    } catch (error) {
      console.error("[StudioLink Audit] No se pudo escribir el registro:", error instanceof Error ? error.message : "unknown error");
    }
  }

  // Write operations are fail-closed: the approval event must be persisted
  // before the editor adapter is invoked.
  async function auditRequired(event: Record<string, unknown>): Promise<void> {
    await writeAudit(options.auditPath, event);
  }

  function rateAllowed(client: string): boolean {
    const timestamp = now();
    const recent = (requestsByClient.get(client) ?? []).filter(item => timestamp - item < 60_000);
    if (recent.length >= options.rateLimit) {
      requestsByClient.set(client, recent);
      return false;
    }
    recent.push(timestamp);
    requestsByClient.set(client, recent);
    return true;
  }

  function claimRequestId(requestId: string): "claimed" | "duplicate" | "capacity" {
    const timestamp = now();
    for (const [id, seenAt] of trackedRequestIds) {
      if (timestamp - seenAt >= REQUEST_ID_TTL_MS) trackedRequestIds.delete(id);
    }
    if (trackedRequestIds.has(requestId)) return "duplicate";
    if (trackedRequestIds.size >= MAX_TRACKED_REQUEST_IDS) return "capacity";
    trackedRequestIds.set(requestId, timestamp);
    return "claimed";
  }

  const server = createServer(async (req, res) => {
    if (req.method !== "GET" && req.method !== "POST") {
      return send(res, 405, { error: "Method not allowed" });
    }
    if (!authorized(req, options.token)) {
      return send(res, 401, { code: "UNAUTHORIZED", error: "Missing or invalid Bridge token" });
    }
    if (!rateAllowed("loopback-client")) {
      return send(res, 429, { code: "RATE_LIMITED", error: "Too many requests; retry after one minute." });
    }

    const url = new URL(req.url ?? "/", `http://${HOST}`);
    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, { ok: true, service: "studiolink-bridge", version: "0.1.0" });
    }
    if (req.method === "GET" && url.pathname === "/v1/capabilities") {
      try {
        const rustudioCapabilities = await options.rustudio.capabilities();
        return send(res, 200, {
          protocolVersion: "0.1",
          editors: [rustudioCapabilities, mobileCapabilities]
        });
      } catch {
        return send(res, 502, {
          code: "EDITOR_UNAVAILABLE",
          error: "Rustudio capabilities are temporarily unavailable."
        });
      }
    }
    if (req.method === "POST" && url.pathname === "/v1/tools/call") {
      const operationController = new AbortController();
      const abortForDisconnect = () => {
        if (!operationController.signal.aborted) {
          operationController.abort(new Error("HTTP client disconnected."));
        }
      };
      // IncomingMessage reports a cancelled request independently of whether
      // ServerResponse has emitted close yet. Observe both sides of the socket:
      // a client may abort while the approval audit is still being flushed.
      req.once("aborted", abortForDisconnect);
      req.once("close", () => {
        if (!req.complete) abortForDisconnect();
      });
      req.socket.once("close", abortForDisconnect);
      res.once("close", () => {
        if (!res.writableEnded) abortForDisconnect();
      });
      if (!isJsonContentType(req.headers["content-type"])) {
        return send(res, 415, { code: "UNSUPPORTED_MEDIA_TYPE", error: "Content-Type must be application/json." });
      }

      let requestId = "unknown";
      let editor: EditorId | undefined;
      let tool: ToolName | undefined;
      const startedAt = now();
      let dispatchStarted = false;
      try {
        const parsedBody = await readBody(req);
        if (!isArgumentsObject(parsedBody)) {
          return send(res, 400, { code: "INVALID_REQUEST", error: "Request body must be a JSON object." });
        }
        const body = parsedBody as { id?: unknown; editor?: unknown; tool?: unknown; arguments?: unknown };
        if (!isValidRequestId(body.id)) {
          return send(res, 400, { code: "INVALID_REQUEST_ID", error: "id must be an 8-64 character request identifier." });
        }
        requestId = body.id;
        editor = EditorIdSchema.parse(body.editor);
        const parsedTool = ToolNameSchema.parse(body.tool);
        tool = parsedTool;
        if (!isArgumentsObject(body.arguments)) {
          return send(res, 400, { code: "INVALID_ARGUMENTS", error: "arguments must be an object." });
        }

        const validated = ToolSchemas[parsedTool].parse({ ...body.arguments, editor });
        const requestClaim = claimRequestId(requestId);
        if (requestClaim === "duplicate") {
          await audit({ requestId, editor, tool, outcome: "rejected", code: "REQUEST_REPLAY", durationMs: now() - startedAt });
          return send(res, 409, {
            id: requestId, ok: false,
            error: { code: "REQUEST_REPLAY", message: "This request id was already processed recently. Use a new id for a new operation.", retryable: false },
            completedAt: new Date(now()).toISOString()
          });
        }
        if (requestClaim === "capacity") {
          return send(res, 503, {
            id: requestId, ok: false,
            error: { code: "REQUEST_ID_CAPACITY", message: "The Bridge request replay-protection cache is full; retry after it expires.", retryable: true },
            completedAt: new Date(now()).toISOString()
          });
        }
        if (editor !== "rustudio") {
          await audit({
            requestId, editor, tool, outcome: "rejected", code: "EDITOR_DISCONNECTED",
            durationMs: now() - startedAt
          });
          return send(res, 409, {
            id: requestId, ok: false,
            error: { code: "EDITOR_DISCONNECTED", message: "Mobile Studio Adapter is not implemented or connected.", retryable: false },
            completedAt: new Date(now()).toISOString()
          });
        }

        if (!ReadOnlyTools.has(parsedTool) && !(await approve(parsedTool, validated as Record<string, unknown>))) {
          await audit({ requestId, editor, tool, outcome: "denied", code: "USER_DENIED", durationMs: now() - startedAt });
          return send(res, 403, {
            id: requestId, ok: false,
            error: { code: "USER_DENIED", message: "La operación no fue aprobada en la terminal local.", retryable: false },
            completedAt: new Date(now()).toISOString()
          });
        }

        if (res.destroyed || res.writableEnded) return;
        const data = await dispatchWithRequiredAudit(
          ReadOnlyTools.has(parsedTool),
          () => auditRequired({
            requestId, editor, tool: parsedTool, outcome: "approved-dispatch",
            durationMs: now() - startedAt
          }),
          () => {
            if (operationController.signal.aborted || req.socket.destroyed || res.destroyed || res.writableEnded) {
              throw new Error("HTTP client disconnected before editor dispatch.");
            }
            dispatchStarted = true;
            return options.rustudio.call(parsedTool, validated as Record<string, unknown>, operationController.signal);
          }
        );
        if (operationController.signal.aborted) {
          await audit({ requestId, editor, tool, outcome: dispatchStarted ? "client-disconnected-unknown" : "client-disconnected-before-dispatch", durationMs: now() - startedAt });
          return;
        }
        await audit({ requestId, editor, tool, outcome: "success", durationMs: now() - startedAt });
        return send(res, 200, { id: requestId, ok: true, data, completedAt: new Date(now()).toISOString() });
      } catch (error) {
        if (operationController.signal.aborted) {
          await audit({ requestId, editor, tool, outcome: dispatchStarted ? "client-disconnected-unknown" : "client-disconnected-before-dispatch", durationMs: now() - startedAt });
          return;
        }
        const message = error instanceof Error ? error.message : "Unknown adapter error";
        const validationError = error && typeof error === "object" && "issues" in error;
        const status = validationError || message.includes("valid JSON") ? 400 : message.includes("256 KiB") ? 413 : 502;
        const code = validationError ? "INVALID_ARGUMENTS" : status === 400 ? "INVALID_JSON" : "EDITOR_ERROR";
        await audit({ requestId, editor, tool, outcome: "error", code, durationMs: now() - startedAt });
        return send(res, status, {
          id: requestId, ok: false,
          error: { code, message: status === 400 ? "Request validation failed." : message, retryable: status === 502 },
          completedAt: new Date(now()).toISOString()
        });
      }
    }
    return send(res, 404, { code: "NOT_FOUND", error: "Unknown endpoint" });
  });

  // Bound HTTP connection lifetimes to reduce resource exhaustion from stalled clients.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 100;
  return server;
}

export async function startBridge(): Promise<{ server: Server; rustudio: RustudioAdapter }> {
  const port = Number(process.env.STUDIOLINK_BRIDGE_PORT ?? 44756);
  const token = process.env.STUDIOLINK_BRIDGE_TOKEN;
  const rateLimit = Number(process.env.STUDIOLINK_RATE_LIMIT_PER_MINUTE ?? 60);
  if (!token || token.length < 32) {
    throw new Error("STUDIOLINK_BRIDGE_TOKEN es obligatorio y debe tener al menos 32 caracteres.");
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("STUDIOLINK_BRIDGE_PORT debe estar entre 1024 y 65535.");
  }
  if (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 600) {
    throw new Error("STUDIOLINK_RATE_LIMIT_PER_MINUTE debe estar entre 1 y 600.");
  }

  const rustudio = new RustudioAdapter();
  const auditPath = resolve(process.env.STUDIOLINK_AUDIT_PATH ?? ".studiolink-audit.jsonl");
  const server = createBridgeServer({ token, auditPath, rateLimit, rustudio });
  server.listen(port, HOST, () => {
    console.error(`[StudioLink Bridge] listening on http://${HOST}:${port}`);
    void rustudio.connect().catch(error => console.error("[Rustudio Adapter]", error));
  });

  const shutdown = async () => {
    await rustudio.close();
    server.close(() => process.exit(0));
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  return { server, rustudio };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void startBridge().catch(error => {
    console.error("[StudioLink Bridge]", error instanceof Error ? error.message : "Startup failed");
    process.exitCode = 1;
  });
}
