export const INFERENCE_PROFILE = {
  modelId: "qwen4-35b-a3b-ud-q4_k_m",
  name: "Qwen4-35B-A3B",
  serverModel: "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M",
  projectorId: "qwen4-35b-a3b-mmproj-bf16",
  encoderId: "qwen3-embedding-0.6b-int8",
  encoderContextTokens: 1024,
  minimumContextTokens: 32_768,
  maximumContextTokens: 131_072,
  imageContextTokens: 8_192,
  imageTokens: 2_048,
  minimumMacMemoryBytes: 24 * 1024 ** 3,
  runtimeBuild: "splash@1.7.6",
} as const;
