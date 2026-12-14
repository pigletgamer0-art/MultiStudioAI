import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { ToolSchemas, ToolNameSchema, type ToolName } from "./contracts.js";
import { callEditorTool, getCapabilities, BridgeError } from "./bridge.js";

const server = new McpServer({
  name: "studiolink-mcp",
  version: "0.1.0",
  instructions: "StudioLink MCP conecta herramientas autorizadas con editores Roblox. Consulta capacidades antes de operar. Nunca asumas que un editor soporta una herramienta que no anuncia."
});

function textResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

server.registerTool(
  "studiolink_status",
  {
    description: "Devuelve el estado y las capacidades anunciadas por Rustudio y Mobile Studio.",
    inputSchema: { editor: z.enum(["rustudio", "mobile-studio"]).optional() }
  },
  async ({ editor }) => {
    try {
      if (editor) return textResult(await getCapabilities(editor));
      const results = await Promise.all([
        getCapabilities("rustudio"), getCapabilities("mobile-studio")
      ]);
      return textResult({ editors: results });
    } catch (error) {
      return { ...textResult({ error: error instanceof Error ? error.message : "Error desconocido" }), isError: true };
    }
  }
);

const descriptions: Record<ToolName, string> = {
  get_project: "Obtiene metadatos del proyecto abierto.",
  get_objects: "Inspecciona el árbol de objetos del proyecto.",
  create_part: "Crea una pieza 3D con propiedades validadas.",
  create_script: "Crea un Script, LocalScript o ModuleScript.",
  edit_script: "Reemplaza el contenido de un script existente.",
  run_project: "Inicia, ejecuta en modo servidor o detiene una prueba.",
  get_errors: "Consulta los mensajes de error disponibles en el editor.",
  get_screenshot: "Solicita una captura del editor si el adaptador la admite.",
  create_model: "Crea un Model en la jerarquía del proyecto.",
  modify_lighting: "Modifica propiedades permitidas de Lighting.",
  create_gui: "Crea un objeto de interfaz gráfica."
};

for (const tool of ToolNameSchema.options) {
  const schema = ToolSchemas[tool];
  server.registerTool(
    tool,
    { description: descriptions[tool], inputSchema: schema },
    async (args) => {
      try {
        const parsed = schema.parse(args);
        const editor = parsed.editor;
        const data = await callEditorTool(editor, tool, parsed as Record<string, unknown>);
        return textResult({ ok: true, editor, tool, data });
      } catch (error) {
        const message = error instanceof BridgeError ? error.message : error instanceof Error ? error.message : "Error inesperado";
        const code = error instanceof BridgeError ? error.code : "VALIDATION_OR_INTERNAL_ERROR";
        return { ...textResult({ ok: false, tool, code, error: message }), isError: true };
      }
    }
  );
}

void serveStdio(() => server);
console.error("[StudioLink MCP] Servidor iniciado por stdio. Las herramientas solo operan cuando un Bridge y un editor compatible están conectados.");
