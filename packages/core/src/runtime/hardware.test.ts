import { describe, expect, it } from "vitest";
import { resolveAgentSessionCapacity, resolveInferenceHardwarePolicy } from "./hardware.js";

const GiB = 1024 * 1024 * 1024;

describe("automatic inference hardware policy", () => {
  it.each([
    [48, 36],
    [32, 24],
    [24, 18],
  ])("uses a %d GiB Mac with a %d GiB model and context budget", (memory, budget) => {
    expect(resolveInferenceHardwarePolicy("auto", "darwin", memory * GiB, "Apple M3")).toEqual({
      supported: true,
      memoryBudgetBytes: budget * GiB,
    });
  });

  it("rejects an 8 GiB Mac before inference starts", () => {
    expect(resolveInferenceHardwarePolicy("auto", "darwin", 8 * GiB, "Apple M3")).toEqual({
      supported: false,
      message: "Garden Desk requires a Mac with at least 24 GB of memory.",
    });
  });

  it("rejects chips older than M3 even with sufficient memory", () => {
    expect(resolveInferenceHardwarePolicy("auto", "darwin", 48 * GiB, "Apple M2 Max")).toEqual({
      supported: false,
      message: "Garden Desk requires a Mac with an M3 or later chip.",
    });
  });

  it("allocates the Windows x64 inference budget", () => {
    expect(resolveInferenceHardwarePolicy("auto", "win32", 64 * GiB)).toEqual({
      supported: true,
      memoryBudgetBytes: 48 * GiB,
    });
  });

  it("checks hardware before an explicit profile", () => {
    expect(resolveInferenceHardwarePolicy("local16", "darwin", 48 * GiB, "Apple M3")).toEqual({
      supported: true,
      memoryBudgetBytes: 36 * GiB,
    });
    expect(
      resolveInferenceHardwarePolicy("local16", "darwin", 12 * GiB, "Apple M3").supported,
    ).toBe(false);
  });
});

describe("agent VM memory policy", () => {
  it.each([
    [16, 10, 2],
    [24, 16, 4],
    [32, 16, 12],
    [48, 16, 28],
  ])("allows %d GiB Macs %d GiB inference and %d agent VMs", (memory, inference, sessions) => {
    expect(resolveAgentSessionCapacity(inference * GiB, memory * GiB, 256)).toBe(sessions);
  });

  it("keeps concurrent guests inside the host processors", () => {
    expect(resolveAgentSessionCapacity(16 * GiB, 128 * GiB, 8)).toBe(2);
  });
});
