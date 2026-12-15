import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import type { ToolName } from "./contracts.js";

function safeSummary(tool: ToolName, args: Record<string, unknown>): string {
  switch (tool) {
    case "create_part": return `pieza "${String(args.name)}" en Workspace`;
    case "create_script": return `script "${String(args.path)}" (${Buffer.byteLength(String(args.source ?? ""), "utf8")} bytes de código)`;
    case "edit_script": return `reemplazar código de "${String(args.path)}" (${Buffer.byteLength(String(args.source ?? ""), "utf8")} bytes)`;
    case "run_project": return `playtest: ${String(args.mode)}`;
    case "create_model": return `modelo "${String(args.name)}" bajo ${String(args.parentPath ?? "Workspace")}`;
    case "modify_lighting": return `cambiar Lighting: ${Object.keys((args.properties ?? {}) as object).join(", ")}`;
    case "create_gui": return `crear ${String(args.className)} "${String(args.name)}"`;
    default: return tool;
  }
}

export async function confirmOperation(
  tool: ToolName,
  args: Record<string, unknown>,
  input: Readable & { isTTY?: boolean } = process.stdin,
  output: Writable = process.stderr
): Promise<boolean> {
  if (!input.isTTY) {
    output.write("[StudioLink Approval] Denegado: se requiere una terminal interactiva para aprobar esta operación.\n");
    return false;
  }
  const terminal = createInterface({ input, output });
  try {
    const summary = safeSummary(tool, args);
    const signal = AbortSignal.timeout(120_000);\n    const answer = await terminal.question(`\n[StudioLink Approval] Solicitud: ${summary}\n¿Autorizar esta única operación? Escribe YES para continuar (máximo 2 minutos): `, { signal }).catch(() => "");
    return answer.trim() === "YES";
  } finally {
    terminal.close();
  }
}
