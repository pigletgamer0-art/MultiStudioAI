import { z } from "zod";

export const EditorIdSchema = z.enum(["rustudio", "mobile-studio"]);
export type EditorId = z.infer<typeof EditorIdSchema>;

export const ToolNameSchema = z.enum([
  "get_project", "get_objects", "create_part", "create_script",
  "edit_script", "run_project", "get_errors", "get_screenshot",
  "create_model", "modify_lighting", "create_gui"
]);
export type ToolName = z.infer<typeof ToolNameSchema>;

export const Vector3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
export const Size3Schema = z.tuple([z.number().positive().finite(), z.number().positive().finite(), z.number().positive().finite()]);
export const Color3Schema = z.tuple([
  z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)
]);

// Paths are Roblox instance paths, not filesystem paths or arbitrary expressions.
export const InstancePathSchema = z.string().min(1).max(512)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/, "Use a dotted Roblox instance path (e.g. Workspace.Model.Part).");

const LightingPropertiesSchema = z.record(
  z.string(),
  z.union([z.number().finite(), z.boolean(), Color3Schema])
).refine(properties => {
  const allowed = new Set([
    "Ambient", "Brightness", "ClockTime", "ColorShift_Bottom", "ColorShift_Top",
    "EnvironmentDiffuseScale", "EnvironmentSpecularScale", "ExposureCompensation",
    "FogColor", "FogEnd", "FogStart", "GeographicLatitude", "GlobalShadows",
    "OutdoorAmbient", "ShadowSoftness"
  ]);
  const keys = Object.keys(properties);
  return keys.length > 0 && keys.length <= 20 && keys.every(key => allowed.has(key));
}, "Contains an unsupported Lighting property.");

export const ToolSchemas = {
  get_project: z.object({ editor: EditorIdSchema }),
  get_objects: z.object({
    editor: EditorIdSchema,
    path: InstancePathSchema.optional(),
    depth: z.number().int().min(1).max(12).default(4),
    limit: z.number().int().min(1).max(2000).default(200),
    offset: z.number().int().min(0).default(0)
  }),
  create_part: z.object({
    editor: EditorIdSchema,
    name: z.string().min(1).max(100),
    shape: z.enum(["Block", "Ball", "Cylinder"]).default("Block"),
    position: Vector3Schema.default([0, 5, 0]),
    size: Size3Schema.default([4, 1, 2]),
    color: Color3Schema.optional(),
    anchored: z.boolean().default(true)
  }),
  create_script: z.object({
    editor: EditorIdSchema,
    path: InstancePathSchema,
    className: z.enum(["Script", "LocalScript", "ModuleScript"]),
    source: z.string().max(100_000)
  }),
  edit_script: z.object({
    editor: EditorIdSchema,
    path: InstancePathSchema,
    source: z.string().max(100_000)
  }),
  run_project: z.object({
    editor: EditorIdSchema,
    mode: z.enum(["play", "run", "stop"])
  }),
  get_errors: z.object({
    editor: EditorIdSchema,
    limit: z.number().int().min(1).max(200).default(50)
  }),
  get_screenshot: z.object({ editor: EditorIdSchema }),
  create_model: z.object({
    editor: EditorIdSchema,
    name: z.string().min(1).max(100),
    parentPath: InstancePathSchema.optional()
  }),
  modify_lighting: z.object({
    editor: EditorIdSchema,
    properties: LightingPropertiesSchema
  }),
  create_gui: z.object({
    editor: EditorIdSchema,
    name: z.string().min(1).max(100),
    className: z.enum(["ScreenGui", "Frame", "TextLabel", "TextButton", "ImageLabel", "ImageButton"]),
    parentPath: InstancePathSchema.default("StarterGui")
  })
} as const;

export type ToolArguments = { [K in ToolName]: z.infer<(typeof ToolSchemas)[K]> };

export interface EditorCapabilities {
  editor: EditorId;
  version: string;
  connected: boolean;
  tools: ToolName[];
  platform?: "desktop" | "android" | "web" | "unknown";
  toolGroups?: string[];
  groupsKnown?: boolean;
}

export interface BridgeRequest {
  id: string;
  type: "tool.call";
  editor: EditorId;
  tool: ToolName;
  arguments: Record<string, unknown>;
  requestedAt: string;
}

export interface BridgeResponse {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string; retryable: boolean };
  completedAt: string;
}

export const ReadOnlyTools = new Set<ToolName>(["get_project", "get_objects", "get_errors", "get_screenshot"]);
export const DestructiveTools = new Set<ToolName>(["create_part", "create_script", "edit_script", "run_project", "create_model", "modify_lighting", "create_gui"]);
