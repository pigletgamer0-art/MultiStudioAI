import { describe, expect, it } from "vitest";
import { filterRustudioToolsByGroups, RUSTUDIO_TOOL_MAP } from "./rustudio-adapter.js";

describe("Rustudio MCP compatibility map", () => {
  it("maps the eleven StudioLink operations to Rustudio's documented MCP tools", () => {
    expect(RUSTUDIO_TOOL_MAP).toMatchObject({
      get_project: ["session_info"],
      get_objects: ["get_tree"],
      create_part: ["create_instance"],
      create_script: ["create_instance", "set_source"],
      edit_script: ["set_source"],
      run_project: ["play", "stop"],
      get_errors: ["read_output"],
      get_screenshot: ["screenshot"],
      create_model: ["create_instance"],
      modify_lighting: ["set_properties"],
      create_gui: ["create_instance"]
    });
  });

  it("filters operations by Rustudio's enabled tool groups", () => {
    const all = Object.keys(RUSTUDIO_TOOL_MAP) as (keyof typeof RUSTUDIO_TOOL_MAP)[];
    expect(filterRustudioToolsByGroups(all, ["read"])).toEqual([
      "get_project", "get_objects", "get_errors", "get_screenshot"
    ]);
    expect(filterRustudioToolsByGroups(all, ["edit"])).toEqual([
      "create_part", "create_script", "edit_script", "create_model", "modify_lighting", "create_gui"
    ]);
    expect(filterRustudioToolsByGroups(all, ["play"])).toEqual(["run_project"]);
  });
});
