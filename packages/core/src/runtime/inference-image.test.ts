// biome-ignore lint/style/noRestrictedImports: isolated image fixtures use temporary files.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuditEventInput } from "@gardendesk/shared";
import { FakeInferenceWorker } from "@gardendesk/workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelResolver } from "./models.js";
import { ResourceScheduler } from "./scheduler.js";
import { InferenceSupervisor } from "./supervisor.js";

const roots: string[] = [];
const GiB = 1024 * 1024 * 1024;
const chatInput = {
  modelId: "test-model",
  messages: [{ role: "user" as const, text: "ready" }],
  tools: [],
  contextSize: "auto" as const,
  maxTokens: 8,
  temperature: 0,
  thinking: "none" as const,
};

async function modelResolver(): Promise<ModelResolver> {
  const root = await mkdtemp(join(tmpdir(), "garden-desk-image-models-"));
  roots.push(root);
  const path = join(root, "model.gguf");
  await writeFile(path, "model");
  return {
    resolve: async () => ({ path, byteLength: 5, async dispose() {} }),
  } as unknown as ModelResolver;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("M3 image inference residency", () => {
  it("keeps the chat model loaded across an image inspection", async () => {
    const events: AuditEventInput[] = [];
    const imageRoot = await mkdtemp(join(tmpdir(), "garden-desk-image-inference-"));
    roots.push(imageRoot);
    const imagePath = join(imageRoot, "image.png");
    await writeFile(imagePath, "image");
    const worker = new FakeInferenceWorker();
    const unload = vi.spyOn(worker, "unload");
    const inference = new InferenceSupervisor(
      worker,
      await modelResolver(),
      new ResourceScheduler(12 * GiB),
      (event) => events.push(event),
      {
        async inspect(execution) {
          expect(await readFile(execution.modelPath, "utf8")).toBe("model");
          expect(await readFile(execution.projectorPath, "utf8")).toBe("model");
          expect(execution.imagePath).toBe(imagePath);
          return { text: "Image facts." };
        },
      },
    );
    await inference.chat(chatInput);
    await expect(
      inference.inspectImage({
        imagePath,
        modelId: "test-model",
        projectorModelId: "test-projector",
        prompt: "Inspect it.",
      }),
    ).resolves.toBe("Image facts.");
    await inference.chat(chatInput);
    expect(unload).toHaveBeenCalledTimes(0);
    expect(events.map((event) => event.type)).toEqual([
      "inference.chat",
      "inference.vision",
      "inference.chat",
    ]);
    await inference.close();
  });
});

describe("M3 image inference cleanup", () => {
  it("releases the memory lease when staged cleanup fails", async () => {
    const events: AuditEventInput[] = [];
    const scheduler = new ResourceScheduler(12 * GiB);
    const disposeOrder: number[] = [];
    let resolveCount = 0;
    const models = {
      async resolve() {
        const index = resolveCount++;
        return {
          path: `/tmp/model-${index}.gguf`,
          async dispose() {
            disposeOrder.push(index);
            if (index === 1) throw new Error("projector_cleanup_failed");
          },
        };
      },
    } as unknown as ModelResolver;
    const inference = new InferenceSupervisor(
      new FakeInferenceWorker(),
      models,
      scheduler,
      (event) => events.push(event),
      {
        async inspect() {
          return { text: "Image facts." };
        },
      },
    );
    await expect(
      inference.inspectImage({
        imagePath: "/tmp/image.png",
        modelId: "test-model",
        projectorModelId: "test-projector",
        prompt: "Inspect it.",
      }),
    ).rejects.toThrow("projector_cleanup_failed");
    scheduler.reserve("generate").release();
    expect(disposeOrder).toEqual([1, 0]);
    expect(events).toMatchObject([{ type: "inference.vision", outcome: "failed" }]);
  });
});
