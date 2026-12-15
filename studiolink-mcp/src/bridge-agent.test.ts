import { describe, expect, it } from "vitest";
import { EditorIdSchema, ToolNameSchema, ToolSchemas } from "./contracts.js";

describe("Bridge request validation", () => {
  it("rejects unknown editor and tool names", () => {
    expect(() => EditorIdSchema.parse("unknown-editor")).toThrow();
    expect(() => ToolNameSchema.parse("execute_shell")).toThrow();
  });

  it("validates payloads at the Bridge boundary, not only at the MCP boundary", () => {
    expect(() => ToolSchemas.create_part.parse({ editor: "rustudio", name: "Part", size: [1, 0, 1] })).toThrow();
    expect(() => ToolSchemas.edit_script.parse({ editor: "rustudio", path: "../Workspace.Script", source: "print(1)" })).toThrow();
  });

  it("does not permit unknown Lighting properties or string values", () => {
    expect(() => ToolSchemas.modify_lighting.parse({ editor: "rustudio", properties: { Parent: "Workspace" } })).toThrow();
    expect(() => ToolSchemas.modify_lighting.parse({ editor: "rustudio", properties: { Brightness: "very bright" } })).toThrow();
  });
});
