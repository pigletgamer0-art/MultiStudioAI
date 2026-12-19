import { describe, expect, it } from "vitest";
import { isArgumentsObject, isRecord, isValidRequestId } from "./request-policy.js";

describe("Bridge request envelope guards", () => {
  it("accepts only non-null, non-array objects", () => {
    expect(isRecord({ id: "request-123" })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("object")).toBe(false);
    expect(isRecord(42)).toBe(false);
  });

  it("validates request identifiers without coercion", () => {
    expect(isValidRequestId("request-123")).toBe(true);
    expect(isValidRequestId("12345678")).toBe(true);
    expect(isValidRequestId("short")).toBe(false);
    expect(isValidRequestId("invalid id")).toBe(false);
    expect(isValidRequestId(null)).toBe(false);
    expect(isValidRequestId(12345678)).toBe(false);
  });

  it("requires arguments to be a JSON object", () => {
    expect(isArgumentsObject({})).toBe(true);
    expect(isArgumentsObject({ path: "Workspace" })).toBe(true);
    expect(isArgumentsObject(null)).toBe(false);
    expect(isArgumentsObject([])).toBe(false);
  });
});
