import { describe, expect, it } from "vitest";
import { nativeRuntimePackages } from "./runtime-package-contract.js";

describe("inference package contract", () => {
  it("selects Basalt on Windows x64", () => {
    expect(nativeRuntimePackages("win32", "x64")).toEqual(["windows-basalt-x64"]);
  });

  it("preserves the certified Apple silicon Metal package", () => {
    expect(nativeRuntimePackages("darwin", "arm64")).toEqual(["macos-arm64"]);
  });
});
