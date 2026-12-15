import { describe, expect, it } from "vitest";
import { Readable, Writable } from "node:stream";
import { confirmOperation } from "./approval.js";

describe("local operation approval", () => {
  it("denies writes when no interactive terminal is attached", async () => {
    let output = "";
    const sink = new Writable({
      write(chunk, _encoding, callback) { output += chunk.toString(); callback(); }
    });
    const approved = await confirmOperation(
      "edit_script",
      { path: "ServerScriptService.Main", source: "print('hello')" },
      Readable.from([]),
      sink
    );
    expect(approved).toBe(false);
    expect(output).toContain("terminal interactiva");
  });
});
