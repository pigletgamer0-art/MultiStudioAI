import { describe, expect, it } from "vitest";
import { isJsonContentType } from "./http-policy.js";

describe("Bridge HTTP content type policy", () => {
  it("accepts application/json with optional parameters and case differences", () => {
    expect(isJsonContentType("application/json")).toBe(true);
    expect(isJsonContentType("Application/JSON; charset=utf-8")).toBe(true);
  });

  it("rejects absent, malformed, and non-JSON media types", () => {
    expect(isJsonContentType(undefined)).toBe(false);
    expect(isJsonContentType("")).toBe(false);
    expect(isJsonContentType("text/plain")).toBe(false);
    expect(isJsonContentType("application/x-www-form-urlencoded")).toBe(false);
    expect(isJsonContentType("application/jsonp")).toBe(false);
  });
});
