import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { createGardenDeskCore } from "@gardendesk/core";
import { type EmbeddingResult, INFERENCE_PROFILE, type InferenceProfile } from "@gardendesk/shared";
import { prepareAgentModelStore } from "./agent-model-store.js";

const modelRoot = join(process.cwd(), "packages/eval/.generated/models");
async function generate(profile: InferenceProfile, modelId: string) {
  const workspaceDir = await mkdtemp(join(tmpdir(), `garden-desk-m2-${profile}-`));
  try {
    const core = await createGardenDeskCore({ workspaceDir, modelStoreDir: modelRoot, profile });
    try {
      return await core.generate({
        modelId,
        prompt: 'Return a JSON object whose only field is "status" and value is "ok".',
        jsonSchema: {
          type: "object",
          properties: { status: { const: "ok" } },
          required: ["status"],
          additionalProperties: false,
        },
        contextSize: 2048,
        maxTokens: 32,
      });
    } finally {
      await core.close();
    }
  } finally {
    await rm(workspaceDir, { recursive: true, force: true });
  }
}

await prepareAgentModelStore(modelRoot);
console.log("M2 macOS: running Qwen3 embedding canary.");
const workspaceDir = await mkdtemp(join(tmpdir(), "garden-desk-m2-embedding-"));
let embedding: EmbeddingResult;
try {
  const core = await createGardenDeskCore({
    workspaceDir,
    modelStoreDir: modelRoot,
    profile: "local16",
  });
  try {
    embedding = await core.embed({
      modelId: INFERENCE_PROFILE.encoderId,
      input: "Garden Desk offline retrieval smoke",
      contextSize: 512,
    });
  } finally {
    await core.close();
  }
} finally {
  await rm(workspaceDir, { recursive: true, force: true });
}

const local16 = await generate("local16", INFERENCE_PROFILE.modelId);
const report = {
  schemaVersion: 1,
  platform: process.platform,
  architecture: process.arch,
  totalMemoryBytes: totalmem(),
  runtimeBuild: INFERENCE_PROFILE.runtimeBuild,
  embedding: { dimensions: embedding.vector.length, memory: embedding.memory },
  local16: { value: local16.value, memory: local16.memory },
  cleanShutdown: true,
};
await mkdir(join(process.cwd(), "packages/eval/.generated/reports"), { recursive: true });
await writeFile(
  join(process.cwd(), "packages/eval/.generated/reports/m2-macos.json"),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report));
