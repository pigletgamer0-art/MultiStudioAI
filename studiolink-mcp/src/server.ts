import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { ToolSchemas, ToolNameSchema, ReadOnlyTools, type ToolName } from "./contracts.js";
import { callEditorTool, getCapabilities, BridgeError } from "./bridge.js";

const server = new McpServer({
  name: "studiolink-mcp",
  version: "0.1.0",
  description: "StudioLink MCP conecta herramientas autorizadas con editores Roblox. Consulta capacidades antes de operar; no asumas compatibilidad no anunciada."
});

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

const writesEnabled = process.env.STUDIOLINK_ALLOW_WRITES === "true";

server.registerTool(
  "studiolink_status",
  { description: "Devuelve el estado y las capacidades anunciadas por Rustudio y Mobile Studio, e indica la política local de escritura.", inputSchema: { editor: z.enum(["rustudio", "mobile-studio"]).optional() } },
  async ({ editor }) => {
    try {
      const editors = editor ? [await getCapabilities(editor)] : await Promise.all([getCapabilities("rustudio"), getCapabilities("mobile-studio")]);
      return textResult({ writesEnabled, editors });
    } catch (error) {
      return { ...textResult({ error: error instanceof Error ? error.message : "Error desconocido" }), isError: true };
    }
  }
);

const descriptions: Record<ToolName, string> = {
  get_project: "Obtiene metadatos del proyecto abierto.",
  get_objects: "Inspecciona el árbol de objetos del proyecto.",
  create_part: "Crea una pieza 3D con propiedades validadas; requiere habilitar escrituras localmente.",
  create_script: "Crea un Script, LocalScript o ModuleScript; requiere habilitar escrituras localmente.",
  edit_script: "Reemplaza el contenido de un script existente; requiere habilitar escrituras localmente.",
  run_project: "Inicia, ejecuta en modo servidor o detiene una prueba; requiere habilitar escrituras localmente.",
  get_errors: "Consulta los mensajes de error disponibles en el editor.",
  get_screenshot: "Solicita una captura del editor si el adaptador la admite.",
  create_model: "Crea un Model en la jerarquía del proyecto; requiere habilitar escrituras localmente.",
  modify_lighting: "Modifica propiedades permitidas de Lighting; requiere habilitar escrituras localmente.",
  create_gui: "Crea un objeto de interfaz gráfica; requiere habilitar escrituras localmente."
};

for (const tool of ToolNameSchema.options) {
  const schema = ToolSchemas[tool];
  server.registerTool(tool, { description: descriptions[tool], inputSchema: schema }, async (args: unknown) => {
    try {
      const parsed = schema.parse(args);
      if (!ReadOnlyTools.has(tool) && !writesEnabled) {
        throw new BridgeError("Operación bloqueada: configura STUDIOLINK_ALLOW_WRITES=true de forma consciente en el proceso MCP para habilitar modificaciones y playtest.", "WRITES_DISABLED");
      }
      const data = await callEditorTool(parsed.editor, tool, parsed as Record<string, unknown>);
      if (tool === "get_screenshot" && Array.isArray(data)) {
        const content = data.filter((item): item is { type: "text"; text: string } | { type: "image"; data: string; mimeType: string } =>
          !!item && typeof item === "object" &&
          ((("type" in item) && item.type === "text" && "text" in item) ||
           (("type" in item) && item.type === "image" && "data" in item && "mimeType" in item))
        );
        return { content };
      }
      return textResult({ ok: true, editor: parsed.editor, tool, data });
    } catch (error) {
      const message = error instanceof BridgeError ? error.message : error instanceof Error ? error.message : "Error inesperado";
      const code = error instanceof BridgeError ? error.code : "VALIDATION_OR_INTERNAL_ERROR";
      return { ...textResult({ ok: false, tool, code, error: message }), isError: true };
    }
  });
}

void serveStdio(() => server);
console.error("[StudioLink MCP] Servidor iniciado por stdio. Las escrituras están bloqueadas por defecto; consulta studiolink_status.");
