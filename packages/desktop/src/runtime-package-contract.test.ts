import { describe, expect, it } from "vitest";
import { nativeRuntimePackages } from "./runtime-package-contract.js";

describe("Splash package contract", () => {
  it("rejects unsupported Windows hosts", () => {
    expect(() => nativeRuntimePackages("win32", "x64")).toThrow("Unsupported");
  });

  it("preserves the certified Apple silicon Metal package", () => {
    expect(nativeRuntimePackages("darwin", "arm64")).toEqual(["macos-arm64"]);
  });
});
