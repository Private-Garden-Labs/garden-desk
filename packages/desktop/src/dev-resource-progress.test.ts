import { describe, expect, it } from "vitest";
import { developmentResourceStageMessage } from "./dev-resource-progress.js";

describe("desktop development resource progress", () => {
  it("explains long-running offline startup stages", () => {
    expect(developmentResourceStageMessage("inferenceRuntime")).toBe(
      "[Garden Desk startup] Checking and copying Splash and the CPU encoder runtime...",
    );
    expect(developmentResourceStageMessage("manifest")).toBe(
      "[Garden Desk startup] Hashing and recording the complete offline resource package...",
    );
  });
});
