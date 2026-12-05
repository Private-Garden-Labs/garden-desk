import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AuditEventInput, INFERENCE_PROFILE } from "@gardendesk/shared";
import { FakeInferenceWorker } from "@gardendesk/workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceScope } from "../workspace/scope.js";
import type { InferencePort } from "./inference.js";
import { ModelPlacementSettings } from "./model-placement.js";
import { ModelResolver } from "./models.js";
import { ResourceScheduler } from "./scheduler.js";
import { InferenceSupervisor } from "./supervisor.js";

vi.mock("../../../../assets/models.json", async (importOriginal) => {
  const { default: catalog } = await importOriginal<{
    default: typeof import("../../../../assets/models.json");
  }>();
  const models = catalog.models.map((file) => ({
    ...file,
    byteLength: 5,
    sha256: createHash("sha256").update("model").digest("hex"),
  }));
  return { default: { ...catalog, models } };
});

const roots: string[] = [];
const GiB = 1024 * 1024 * 1024;
async function modelResolver(): Promise<ModelResolver> {
  const root = await mkdtemp(join(tmpdir(), "garden-desk-m2-models-"));
  roots.push(root);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("model"));
  return ModelResolver.open(root);
}
const generationInput = {
  modelId: INFERENCE_PROFILE.modelId,
  prompt: "ready",
  jsonSchema: { type: "object" },
  contextSize: 512,
  maxTokens: 8,
};

async function supervisor(port: InferencePort, events: AuditEventInput[]) {
  return new InferenceSupervisor(
    port,
    await modelResolver(),
    new ResourceScheduler(12 * GiB),
    (event) => events.push(event),
  );
}

function expectFailureAudit(events: AuditEventInput[], code: string) {
  expect(events).toMatchObject([
    { type: "inference.generate", outcome: "failed", metadata: { code } },
  ]);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

it("repairs a corrupt read-only model file", async () => {
  const resolver = await modelResolver();
  const { path } = await resolver.resolve(INFERENCE_PROFILE.modelId);
  await chmod(path, 0o600);
  await writeFile(path, "wrong");
  await chmod(path, 0o400);
  await resolver.resolve(INFERENCE_PROFILE.modelId);
  expect(await readFile(path, "utf8")).toBe("model");
  expect((await lstat(path)).mode & 0o222).toBe(0);
});

describe("M2 inference orchestration", () => {
  it("resolves approved models, enforces profile memory, and audits generation", async () => {
    const events: AuditEventInput[] = [];
    const inference = await supervisor(new FakeInferenceWorker(), events);
    const result = await inference.generate(generationInput);
    expect(result.value).toEqual({ result: "ready" });
    expect(result.memory.budgetBytes).toBe(12 * 1024 * 1024 * 1024);
    expect(events).toMatchObject([{ type: "inference.generate", outcome: "succeeded" }]);
  });

  it("rejects missing and modified models", async () => {
    const resolver = await modelResolver();
    await expect(resolver.resolve("missing")).rejects.toThrow("missing_model");
    vi.mocked(fetch).mockResolvedValueOnce(new Response("wrong"));
    await expect(resolver.resolve(INFERENCE_PROFILE.modelId)).rejects.toThrow(
      "model_integrity_failed",
    );
  });

  it("reuses the verified model files after restart without a network request", async () => {
    const resolver = await modelResolver();
    const staged = await resolver.resolve(INFERENCE_PROFILE.modelId);
    expect(fetch).toHaveBeenCalledTimes(process.platform === "win32" ? 1 : 5);
    expect((await lstat(staged.path)).mode & 0o222).toBe(0);
    await staged.dispose();
    vi.mocked(fetch).mockImplementation(() => {
      throw new Error("offline");
    });
    const root = roots.at(-1);
    if (!root) throw new Error("Missing test root.");
    const reopened = await ModelResolver.open(root);
    const cached = await reopened.resolve(INFERENCE_PROFILE.modelId);
    expect(cached.path).toBe(staged.path);
    expect(await readFile(cached.path, "utf8")).toBe("model");
    expect(fetch).toHaveBeenCalledTimes(process.platform === "win32" ? 1 : 5);
  });

  it("keeps the CPU encoder beside the full generation reservation", () => {
    const scheduler = new ResourceScheduler(16 * GiB);
    const lease = scheduler.reserve("generate");
    expect(() => scheduler.reserve("embed")).not.toThrow();
    expect(() => scheduler.reserve("generate")).toThrow("inference_memory_budget_exceeded");
    lease.release();
  });
});

it("saves each placement setting and compares it with the resident model", async () => {
  const root = await mkdtemp(join(tmpdir(), "garden-desk-placement-"));
  roots.push(root);
  await mkdir(join(root, ".garden-desk"));
  const scope = await WorkspaceScope.create(root);
  const defaults = { expertsInRam: true, ngramOnSsd: true };
  const placement = await ModelPlacementSettings.open(scope, defaults);
  expect(placement.get()).toEqual(defaults);
  await Promise.all([placement.set("expertsInRam", false), placement.set("ngramOnSsd", false)]);
  await placement.set("ngramOnSsd", true);
  const saved = await ModelPlacementSettings.open(scope, defaults);
  expect(saved.status(defaults)).toEqual({
    expertsInRam: false,
    ngramOnSsd: true,
    restartRequired: true,
  });
  expect(saved.status(undefined).restartRequired).toBe(false);
  expect(saved.status(saved.get()).restartRequired).toBe(false);
});

describe("M3 model residency", () => {
  it("keeps a successful model resident until manual unload", async () => {
    const events: AuditEventInput[] = [];
    const inference = await supervisor(new FakeInferenceWorker(), events);

    await inference.generate(generationInput);
    await inference.generate(generationInput);

    await expect(inference.modelStatus()).resolves.toMatchObject({
      state: "ready",
      memoryBudgetBytes: 12 * GiB,
      cpuRamBytes: 1024,
      gpuMemoryBytes: 2048,
      contextSizeTokens: 512,
      contextLimitTokens: 65_536,
      contextLimitReason: "certified_standard",
    });
    await expect(inference.unloadModel()).resolves.toBe(true);
    await expect(inference.modelStatus()).resolves.toMatchObject({ state: "unloaded" });
  });

  it("keeps the allocated context after unload and drops live allocation", async () => {
    const inference = await supervisor(new FakeInferenceWorker(), []);

    await inference.generate(generationInput);
    await expect(inference.unloadModel()).resolves.toBe(true);

    const status = await inference.modelStatus();
    expect(status).toMatchObject({
      state: "unloaded",
      contextSizeTokens: 512,
      contextLimitTokens: 65_536,
      contextLimitReason: "certified_standard",
    });
    expect(status.cpuRamBytes).toBeUndefined();
    expect(status.gpuMemoryBytes).toBeUndefined();
    expect(status.memoryBudgetBytes).toBeUndefined();
  });
});

describe("M2 model staging cancellation", () => {
  it("cancels before model installation completes", async () => {
    const resolver = await modelResolver();
    const controller = new AbortController();
    const pending = resolver.resolve(INFERENCE_PROFILE.modelId, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("M2 inference failure audit", () => {
  it.each([
    ["cancelled", 0, "ready"],
    ["timeout", 0, "ready"],
    ["malformed_worker_message", 1, "unloaded"],
    ["worker_crash", 1, "unloaded"],
  ] as const)("audits typed %s worker failures", async (code, expectedUnloads, expectedState) => {
    const events: AuditEventInput[] = [];
    let unloads = 0;
    const port: InferencePort = {
      async unload() {
        unloads += 1;
        return true;
      },
      async execute() {
        throw Object.assign(new Error(code), { code });
      },
    };
    const inference = await supervisor(port, events);
    await expect(inference.generate(generationInput)).rejects.toMatchObject({ code });
    expectFailureAudit(events, code);
    expect(unloads).toBe(expectedUnloads);
    await expect(inference.modelStatus()).resolves.toMatchObject({ state: expectedState });
  });
});

describe("M2 inference shutdown", () => {
  it("cancels and waits for active inference during supervisor shutdown", async () => {
    const events: AuditEventInput[] = [];
    let unloads = 0;
    let markStarted!: () => void;
    const started = new Promise<void>((accept) => {
      markStarted = () => accept();
    });
    const port: InferencePort = {
      async unload() {
        unloads += 1;
        return true;
      },
      execute(execution) {
        markStarted();
        return new Promise((_accept, reject) => {
          const cancelled = () =>
            reject(Object.assign(new Error("cancelled"), { code: "cancelled" }));
          if (execution.signal?.aborted) cancelled();
          else execution.signal?.addEventListener("abort", cancelled, { once: true });
        });
      },
    };
    const inference = await supervisor(port, events);
    const pending = inference.generate(generationInput);
    await started;
    const closing = inference.close();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    await closing;
    expectFailureAudit(events, "cancelled");
    expect(unloads).toBeGreaterThan(0);
  });
});

describe("M2 inference response validation", () => {
  it("audits out-of-memory responses and rejects operation mismatches before success", async () => {
    const events: AuditEventInput[] = [];
    const responses = [
      {
        protocolVersion: 2 as const,
        requestId: "first",
        status: "error" as const,
        error: { code: "out_of_memory" as const, message: "allocation failed" },
      },
      {
        protocolVersion: 2 as const,
        requestId: "second",
        status: "ok" as const,
        operation: "embed" as const,
        vector: [1],
        memory: {
          cpuRamBytes: 1,
          gpuMemoryBytes: 1,
          budgetBytes: 1,
          detectedGpuMemoryBytes: 1,
          gpuMemoryKind: "unified" as const,
          backend: "metal" as const,
          selectedDeviceCount: 1 as const,
        },
      },
    ];
    const port: InferencePort = {
      async unload() {
        return true;
      },
      async execute(execution) {
        const response = responses.shift();
        if (response === undefined) throw new Error("Missing test response.");
        return { ...response, requestId: execution.request.requestId };
      },
    };
    const inference = await supervisor(port, events);
    await expect(inference.generate(generationInput)).rejects.toMatchObject({
      code: "out_of_memory",
    });
    await expect(inference.generate(generationInput)).rejects.toMatchObject({
      code: "malformed_worker_message",
    });
    expect(events).toMatchObject([
      { outcome: "failed", metadata: { code: "out_of_memory" } },
      { outcome: "failed", metadata: { code: "malformed_worker_message" } },
    ]);
  });
});
