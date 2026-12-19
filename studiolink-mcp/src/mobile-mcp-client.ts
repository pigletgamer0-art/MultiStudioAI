import { isJsonContentType } from "./http-policy.js";

export interface NativeMcpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface JsonRpcSuccess<T> { jsonrpc: "2.0"; id: string | number; result: T }
interface JsonRpcFailure { jsonrpc: "2.0"; id: string | number | null; error: { code: number; message: string; data?: unknown } }

function validateJsonSchema(value: unknown, schema: unknown, path = "$" ): string | undefined {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return "Invalid input schema at " + path;
  const rule = schema as Record<string, unknown>;
  if (Array.isArray(rule.enum) && !rule.enum.some(candidate => Object.is(candidate, value))) return "Value at " + path + " is not allowed."; 
  if (Object.prototype.hasOwnProperty.call(rule, "const") && !Object.is(rule.const, value)) return "Value at " + path + " does not match const."; 
  if (Array.isArray(rule.anyOf) && !rule.anyOf.some(candidate => !validateJsonSchema(value, candidate, path))) return "Value at " + path + " matches none of anyOf."; 
  if (Array.isArray(rule.allOf)) for (const candidate of rule.allOf) { const issue = validateJsonSchema(value, candidate, path); if (issue) return issue; } 
  if (Array.isArray(rule.oneOf) && rule.oneOf.filter(candidate => !validateJsonSchema(value, candidate, path)).length !== 1) return "Value at " + path + " must match exactly one oneOf schema.";
  if (rule.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return "Expected object at " + path;
    const obj = value as Record<string, unknown>;
    const props = rule.properties && typeof rule.properties === "object" && !Array.isArray(rule.properties) ? rule.properties as Record<string, unknown> : {};
    if (typeof rule.minProperties === "number" && Object.keys(obj).length < rule.minProperties) return "Too few object properties at " + path;
    if (typeof rule.maxProperties === "number" && Object.keys(obj).length > rule.maxProperties) return "Too many object properties at " + path;
    if (Array.isArray(rule.required)) for (const key of rule.required) if (typeof key === "string" && !(key in obj)) return "Missing required argument " + path + "." + key;
    for (const [key, item] of Object.entries(obj)) {
      if (props[key]) { const issue = validateJsonSchema(item, props[key], path + "." + key); if (issue) return issue; }
      else if (rule.additionalProperties === false) return "Unexpected argument " + path + "." + key;
      else if (rule.additionalProperties && typeof rule.additionalProperties === "object") { const issue = validateJsonSchema(item, rule.additionalProperties, path + "." + key); if (issue) return issue; }
    }
    return undefined;
  }
  if (rule.type === "array") { if (!Array.isArray(value)) return "Expected array at " + path; if (typeof rule.minItems === "number" && value.length < rule.minItems) return "Too few array items at " + path; if (typeof rule.maxItems === "number" && value.length > rule.maxItems) return "Too many array items at " + path; if (rule.items) for (let i=0;i<value.length;i++) { const issue=validateJsonSchema(value[i],rule.items,path+"["+i+"]"); if(issue)return issue; } return undefined; }
  if (rule.type === "string" && typeof value !== "string") return "Expected string at " + path;
  if (rule.type === "string" && typeof value === "string" && typeof rule.minLength === "number" && value.length < rule.minLength) return "String too short at " + path;
  if (rule.type === "string" && typeof value === "string" && typeof rule.maxLength === "number" && value.length > rule.maxLength) return "String too long at " + path;
  if (rule.type === "boolean" && typeof value !== "boolean") return "Expected boolean at " + path;
  if (rule.type === "integer" && !Number.isInteger(value)) return "Expected integer at " + path;
  if (rule.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return "Expected number at " + path;
  if ((rule.type === "number" || rule.type === "integer") && typeof value === "number" && typeof rule.minimum === "number" && value < rule.minimum) return "Number below minimum at " + path;
  if ((rule.type === "number" || rule.type === "integer") && typeof value === "number" && typeof rule.maximum === "number" && value > rule.maximum) return "Number above maximum at " + path;
  return undefined;
}
export class MobileMcpError extends Error {
  constructor(message: string, public readonly code: string, public readonly retryable = false) {
    super(message);
    this.name = "MobileMcpError";
  }
}

/**
 * Experimental client for the native Mobile Studio MCP endpoint.
 * It deliberately supports loopback only until the APK's LAN security
 * and token lifecycle have been verified.
 */
const MOBILE_READ_ONLY_CANDIDATES = new Set(["get_tree", "get_selection", "get_script", "get_output", "get_properties"]);

export class NativeMobileMcpClient {
  private requestId = 0;
  private initialized = false;
  private sessionId: string | undefined;
  private negotiatedProtocolVersion: string | undefined;
  private initializing: Promise<void> | undefined;

  constructor(
    private readonly endpoint = process.env.MOBILE_STUDIO_MCP_URL ?? "",
    private readonly token = process.env.MOBILE_STUDIO_MCP_TOKEN,
    private readonly timeoutMs = 8_000
  ) {}

  private endpointUrl(): URL {
    if (!this.token || this.token.length < 32) {
      throw new MobileMcpError("MOBILE_STUDIO_MCP_TOKEN debe contener al menos 32 caracteres.", "TOKEN_MISSING");
    }
    let url: URL;
    try { url = new URL(this.endpoint); }
    catch { throw new MobileMcpError("Configura MOBILE_STUDIO_MCP_URL con el puerto /mcp que muestra la APK; el puerto real aún no está verificado.", "ENDPOINT_MISSING"); }
    if (url.protocol !== "http:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        url.pathname !== "/mcp" || url.username || url.password || url.search || url.hash) {
      throw new MobileMcpError(
        "La integración nativa solo permite el endpoint HTTP /mcp en loopback, sin credenciales incrustadas ni parámetros adicionales.",
        "NON_LOCAL_ENDPOINT"
      );
    }
    return url;
  }

  private async rpc<T>(method: string, params?: Record<string, unknown>, notification = false): Promise<T | undefined> {
    const url = this.endpointUrl();
    const id = ++this.requestId;
    const payload = notification
      ? { jsonrpc: "2.0", method, ...(params ? { params } : {}) }
      : { jsonrpc: "2.0", id, method, ...(params ? { params } : {}) };
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: "application/json",
          "content-type": "application/json",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
          ...(this.negotiatedProtocolVersion ? { "mcp-protocol-version": this.negotiatedProtocolVersion } : {})
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch {
      throw new MobileMcpError("Mobile Studio MCP no responde en la dirección configurada.", "CONNECTION_FAILED", true);
    }
    if (response.status === 401 || response.status === 403) {
      throw new MobileMcpError("Mobile Studio rechazó la autenticación. Revisa o renueva el token en la aplicación.", "AUTH_REJECTED");
    }
    if (!response.ok) {
      if (response.status === 404 && this.sessionId) {
        // Streamable HTTP servers use 404 to signal an unknown/expired session.
        // Clear local negotiation state so the next operation performs initialize again.
        this.resetSession();
        throw new MobileMcpError(
          "La sesión MCP de Mobile Studio expiró o ya no existe. Se restablecerá en el siguiente intento.",
          "SESSION_EXPIRED",
          true
        );
      }
      throw new MobileMcpError(`Mobile Studio respondió HTTP ${response.status}.`, "HTTP_ERROR", response.status >= 500 || response.status === 429);
    }
    const receivedSessionId = response.headers.get("mcp-session-id");
    if (receivedSessionId) this.sessionId = receivedSessionId;
    if (notification || response.status === 202 || response.status === 204) return undefined;
    const type = response.headers.get("content-type") ?? "";
    if (!isJsonContentType(type)) {
      throw new MobileMcpError("La respuesta no es JSON; el transporte SSE aún no está habilitado porque el framing de la APK no se ha verificado.", "UNSUPPORTED_RESPONSE");
    }
    let body: unknown;
    try { body = await response.json(); }
    catch { throw new MobileMcpError("Mobile Studio devolvió JSON inválido.", "INVALID_JSON_RESPONSE"); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new MobileMcpError("Mobile Studio devolvió una respuesta JSON-RPC inválida.", "INVALID_JSONRPC_RESPONSE");
    }
    const message = body as Record<string, unknown>;
    if (message.jsonrpc !== "2.0" || message.id !== id) {
      throw new MobileMcpError("La respuesta JSON-RPC no coincide con la solicitud.", "RESPONSE_ID_MISMATCH");
    }
    if ("error" in message) {
      const rpcError = message.error;
      if (!rpcError || typeof rpcError !== "object" || !("code" in rpcError) || !("message" in rpcError)) {
        throw new MobileMcpError("Mobile Studio devolvió un error JSON-RPC malformado.", "INVALID_JSONRPC_ERROR");
      }
      const detail = rpcError as { code: unknown; message: unknown };
      if (typeof detail.code !== "number" || typeof detail.message !== "string") {
        throw new MobileMcpError("Mobile Studio devolvió un error JSON-RPC malformado.", "INVALID_JSONRPC_ERROR");
      }
      throw new MobileMcpError(detail.message, `JSONRPC_${detail.code}`);
    }
    if (!("result" in message)) {
      throw new MobileMcpError("La respuesta JSON-RPC no contiene result.", "MISSING_JSONRPC_RESULT");
    }
    return message.result as T;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initializing) return this.initializing;
    this.initializing = (async () => {
      const negotiated = await this.rpc<{
        protocolVersion?: unknown;
        capabilities?: unknown;
        serverInfo?: { name?: unknown; version?: unknown };
      }>("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "studiolink-mobile-adapter", version: "0.1.0" }
      });
      if (!negotiated || typeof negotiated !== "object" ||
          negotiated.protocolVersion !== "2025-03-26" ||
          !negotiated.capabilities || typeof negotiated.capabilities !== "object" ||
          !negotiated.serverInfo || typeof negotiated.serverInfo.name !== "string" ||
          typeof negotiated.serverInfo.version !== "string") {
        throw new MobileMcpError(
          "Mobile Studio no negoció una sesión MCP compatible; la versión y los metadatos del servidor no coinciden con el protocolo esperado.",
          "INCOMPATIBLE_PROTOCOL"
        );
      }
      this.negotiatedProtocolVersion = negotiated.protocolVersion;
      await this.rpc("notifications/initialized", undefined, true);
      this.initialized = true;
    })();
    try { await this.initializing; }
    catch (error) { this.resetSession(); throw error; }
    finally { this.initializing = undefined; }
  }

  async listTools(): Promise<NativeMcpTool[]> {
    await this.initialize();
    const result = await this.rpc<{ tools?: NativeMcpTool[] }>("tools/list");
    if (!result || !Array.isArray(result.tools)) throw new MobileMcpError("Mobile Studio no devolvió un catálogo MCP válido.", "INVALID_TOOL_CATALOG");
    return result.tools.filter(tool => !!tool && typeof tool.name === "string" && !!tool.name);
  }

  async listReadOnlyTools(): Promise<NativeMcpTool[]> {
    const tools = await this.listTools();
    return tools.filter(tool => MOBILE_READ_ONLY_CANDIDATES.has(tool.name) && !!tool.inputSchema && tool.inputSchema.type === "object");
  }

  async callReadOnlyTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!MOBILE_READ_ONLY_CANDIDATES.has(name)) throw new MobileMcpError("La herramienta no pertenece a la lista provisional de operaciones de solo lectura.", "READ_ONLY_TOOL_BLOCKED");
    return this.callTool(name, args);
  }
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)) throw new MobileMcpError("Nombre de herramienta inválido.", "INVALID_TOOL_NAME");
    await this.initialize();
    const tools = await this.listTools();
    const advertised = tools.find(tool => tool.name === name);
    if (!advertised) throw new MobileMcpError(`Mobile Studio no anuncia la herramienta ${name}.`, "TOOL_UNSUPPORTED");
    if (!advertised.inputSchema || advertised.inputSchema.type !== "object") throw new MobileMcpError("La herramienta no publica un esquema de objeto verificable; se bloqueó la llamada.", "TOOL_SCHEMA_MISSING");
    const schemaIssue = validateJsonSchema(args, advertised.inputSchema);
    if (schemaIssue) throw new MobileMcpError("Argumentos rechazados: " + schemaIssue, "INVALID_TOOL_ARGUMENTS");
    const result = await this.rpc<{ content?: unknown[]; isError?: boolean; structuredContent?: unknown }>("tools/call", { name, arguments: args });
    if (result?.isError) throw new MobileMcpError("Mobile Studio informó un error al ejecutar la herramienta.", "TOOL_CALL_FAILED");
    return result?.structuredContent ?? result?.content ?? result;
  }

  resetSession(): void {
    this.initialized = false;
    this.initializing = undefined;
    this.sessionId = undefined;
    this.negotiatedProtocolVersion = undefined;
  }
}
