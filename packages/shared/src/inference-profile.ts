export const runtimeModels = {
  splash: {
    modelId: "qwen4-35b-a3b-ud-q4_k_m",
    serverModel: "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M",
    projectorId: "qwen4-35b-a3b-mmproj-bf16",
    runtimeBuild: "splash@1.7.6",
    speculation: "DFlash2",
  },
  basalt: {
    modelId: "qwen4-35b-a3b-nvfp4",
    serverModel: "Qwen4-35B-A3B-NVFP4",
    projectorId: "qwen4-35b-a3b-nvfp4",
    runtimeBuild: "basalt@640211b1c008d2a745a0ba62aba7d2d900fcd646",
    speculation: "MTP",
  },
} as const;

export type LocalRuntimeId = keyof typeof runtimeModels;
export const HOST_MEMORY_RESERVE_MIB = 4096;
const host = globalThis as { process?: { platform?: string }; navigator?: { userAgent: string } };
const windows =
  host.process?.platform === "win32" ||
  (!host.process && /Windows/i.test(host.navigator?.userAgent ?? ""));
export const LOCAL_RUNTIME_ID: LocalRuntimeId = windows ? "basalt" : "splash";

export const INFERENCE_PROFILE = {
  ...runtimeModels[LOCAL_RUNTIME_ID],
  name: "Qwen4-35B-A3B",
  encoderId: "qwen3-embedding-0.6b-int8",
  encoderContextTokens: 1024,
  minimumContextTokens: 32_768,
  defaultContextTokens: 65_536,
  maximumContextTokens: 131_072,
  imageTokens: 2_048,
  minimumMacMemoryBytes: 24 * 1024 ** 3,
} as const;
