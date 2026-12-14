import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { RustudioAdapter } from "./rustudio-adapter.js";
import type { EditorCapabilities, EditorId, ToolName } from "./contracts.js";

const HOST = "127.0.0.1";
const PORT = Number(process.env.STUDIOLINK_BRIDGE_PORT ?? 44756);
const configuredToken = process.env.STUDIOLINK_BRIDGE_TOKEN;
if (!configuredToken || configuredToken.length < 32) {
  throw new Error("STUDIOLINK_BRIDGE_TOKEN es obligatorio y debe tener al menos 32 caracteres.");
}
const TOKEN: string = configuredToken;

const rustudio = new RustudioAdapter();
const mobileCapabilities: EditorCapabilities = {
  editor: "mobile-studio", version: "not-integrated", connected: false, platform: "android", tools: []
};

function authorized(req: IncomingMessage): boolean {
  const header = req.headers.authorization ?? "";
  const supplied = Buffer.from(header.startsWith("Bearer ") ? header.slice(7) : "");
  const expected = Buffer.from(TOKEN);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function send(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(body);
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
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
const server = createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  if (!authorized(req)) return send(res, 401, { code: "UNAUTHORIZED", error: "Missing or invalid Bridge token" });
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, service: "studiolink-bridge", version: "0.1.0" });
  if (req.method === "GET" && url.pathname === "/v1/capabilities") {
    return send(res, 200, { protocolVersion: "0.1", editors: [await rustudio.capabilities(), mobileCapabilities] });
  }
  if (req.method === "POST" && url.pathname === "/v1/tools/call") {
    try {
      const body = await readBody(req) as { id?: string; editor?: EditorId; tool?: ToolName; arguments?: Record<string, unknown> };
      if (!body.id || !body.editor || !body.tool || !body.arguments) return send(res, 400, { code: "INVALID_ARGUMENTS", error: "id, editor, tool and arguments are required" });
      if (body.editor !== "rustudio") return send(res, 409, { id: body.id, ok: false, error: { code: "EDITOR_DISCONNECTED", message: "Mobile Studio Adapter is not implemented or connected.", retryable: false }, completedAt: new Date().toISOString() });
      const data = await rustudio.call(body.tool, body.arguments);
      return send(res, 200, { id: body.id, ok: true, data, completedAt: new Date().toISOString() });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown adapter error";
      return send(res, 502, { ok: false, error: { code: "EDITOR_ERROR", message, retryable: true }, completedAt: new Date().toISOString() });
    }
  }
  return send(res, 404, { code: "NOT_FOUND", error: "Unknown endpoint" });
});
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
