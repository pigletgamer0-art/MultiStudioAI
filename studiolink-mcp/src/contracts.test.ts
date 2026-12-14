import { describe, expect, it } from "vitest";
import { ToolSchemas, ToolNameSchema } from "./contracts.js";

describe("StudioLink tool contracts", () => {
  it("registers exactly the eleven requested editor tools", () => {
    expect(ToolNameSchema.options).toHaveLength(11);
  });

  it("applies safe defaults to a basic part request", () => {
    const parsed = ToolSchemas.create_part.parse({ editor: "rustudio" });
    expect(parsed.name).toBe("Part");
    expect(parsed.shape).toBe("Block");
    expect(parsed.anchored).toBe(true);
    expect(parsed.position).toEqual([0, 5, 0]);
  });

  it("rejects zero or negative part dimensions", () => {
    expect(() => ToolSchemas.create_part.parse({ editor: "rustudio", size: [4, -1, 2] })).toThrow();
    expect(() => ToolSchemas.create_part.parse({ editor: "rustudio", size: [4, 0, 2] })).toThrow();
  });

  it("rejects script source larger than the configured limit", () => {
    expect(() => ToolSchemas.create_script.parse({
      editor: "rustudio", path: "ServerScriptService.Main", className: "Script", source: "x".repeat(100_001)
    })).toThrow();
  });

  it("rejects unsupported editor identifiers", () => {
    expect(() => ToolSchemas.get_project.parse({ editor: "roblox-studio" })).toThrow();
  });

  it("limits Lighting edits to a non-empty bounded property map", () => {
    expect(() => ToolSchemas.modify_lighting.parse({ editor: "rustudio", properties: {} })).toThrow();
    expect(ToolSchemas.modify_lighting.parse({ editor: "rustudio", properties: { Brightness: 2 } }).properties).toEqual({ Brightness: 2 });
  });
});
