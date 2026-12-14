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

export const ToolSchemas = {
  get_project: z.object({ editor: EditorIdSchema }),
  get_objects: z.object({
    editor: EditorIdSchema,
    path: z.string().max(512).optional(),
    depth: z.number().int().min(1).max(12).default(4)
  }),
  create_part: z.object({
    editor: EditorIdSchema,
    name: z.string().min(1).max(100).default("Part"),
    shape: z.enum(["Block", "Ball", "Cylinder"]).default("Block"),
    position: Vector3Schema.default([0, 5, 0]),
    size: Size3Schema.default([4, 1, 2]),
    color: Color3Schema.optional(),
    anchored: z.boolean().default(true)
  }),
  create_script: z.object({
    editor: EditorIdSchema,
    path: z.string().min(1).max(512),
    className: z.enum(["Script", "LocalScript", "ModuleScript"]),
    source: z.string().max(100_000)
  }),
  edit_script: z.object({
    editor: EditorIdSchema,
    path: z.string().min(1).max(512),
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
  get_screenshot: z.object({
    editor: EditorIdSchema,
    format: z.enum(["png", "jpeg"]).default("png")
  }),
  create_model: z.object({
    editor: EditorIdSchema,
    name: z.string().min(1).max(100),
    parentPath: z.string().max(512).optional()
  }),
  modify_lighting: z.object({
    editor: EditorIdSchema,
    properties: z.record(z.string(), z.union([z.number(), z.boolean(), z.string(), Color3Schema]))
      .refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 20)
  }),
  create_gui: z.object({
    editor: EditorIdSchema,
    name: z.string().min(1).max(100),
    className: z.enum(["ScreenGui", "Frame", "TextLabel", "TextButton", "ImageLabel", "ImageButton"]),
    parentPath: z.string().max(512).default("StarterGui")
  })
} as const;

export type ToolArguments = { [K in ToolName]: z.infer<(typeof ToolSchemas)[K]> };

export interface EditorCapabilities {
  editor: EditorId;
  version: string;
  connected: boolean;
  tools: ToolName[];
  platform?: "desktop" | "android" | "web" | "unknown";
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

export const DestructiveTools = new Set<ToolName>(["create_part", "create_script", "edit_script", "create_model", "modify_lighting", "create_gui"]);
