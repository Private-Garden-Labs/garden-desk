import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { InferenceWorkerRequestSchema } from "@gardendesk/shared";
import { describe, expect, it } from "vitest";
import type {
  NativeWorkerHandle,
  NativeWorkerLauncher,
  NativeWorkerLaunchRequest,
} from "../native/launcher.js";
import { InferenceWorkerClient, InferenceWorkerError } from "./client.js";
import { serverRequest } from "./server-http.js";

class ScriptLauncher implements NativeWorkerLauncher {
  launches = 0;

  constructor(private readonly script: string) {}

  async launch(_request: NativeWorkerLaunchRequest): Promise<NativeWorkerHandle> {
    this.launches += 1;
    const child = spawn(process.execPath, ["-e", this.script], { stdio: "pipe" });
    return {
      process: child,
      async dispose() {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      },
    };
  }
}

const probe = InferenceWorkerRequestSchema.parse({
  protocolVersion: 2,
  requestId: "test",
  jobId: "00000000-0000-4000-8000-000000000001",
  operation: "probe",
  authorityProbePath: "/private/var/empty/denied",
  outOfScopeReadPath: "/private/var/empty/read-denied",
  outOfScopeWritePath: "/private/var/empty/write-denied",
});

const largeGeneration = InferenceWorkerRequestSchema.parse({
  protocolVersion: 2,
  requestId: "large-request",
  jobId: "00000000-0000-4000-8000-000000000003",
  operation: "generate",
  modelId: "test-model",
  prompt: "x".repeat(200_000),
  jsonSchema: { type: "object" },
  contextSize: 512,
  maxTokens: 8,
});

function completionServer() {
  return createServer((req, res) => {
    if (req.url === "/status") {
      res.end(
        JSON.stringify({
          ready: true,
          maximum_context_tokens: 32768,
          memory_actual: { allocated_bytes: 4096 },
        }),
      );
      return;
    }
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "{}" }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 4 }, timings: { prompt_n: 10, prompt_ms: 5, predicted_n: 4, predicted_ms: 8 } })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
}

it("accepts 16384 tool tokens with the pinned server event metadata", async () => {
  const socket = join(tmpdir(), `garden-desk-stream-${process.pid}.sock`);
  const event = `data: ${JSON.stringify({
    choices: [
      {
        finish_reason: null,
        index: 0,
        delta: {
          tool_calls: [{ index: 0, function: { arguments: " code" } }],
        },
      },
    ],
    created: 1788681600,
    id: `chatcmpl-${"x".repeat(32)}`,
    model: "qwen3.8-27b-ud-iq4_xs.gguf",
    system_fingerprint: "b10816",
    object: "chat.completion.chunk",
  })}\n\n`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end(`${event.repeat(16_384)}data: [DONE]\n\n`);
  });
  await new Promise<void>((accept) => server.listen(socket, accept));
  let events = 0;
  try {
    await serverRequest(
      { connect: () => createConnection(socket) } as unknown as NativeWorkerHandle,
      "/v1/chat/completions",
      undefined,
      {
        signal: AbortSignal.timeout(2_000),
        onEvent: () => {
          events += 1;
        },
      },
    );
    expect(events).toBe(16_384);
  } finally {
    await new Promise<void>((accept) => server.close(() => accept()));
  }
});

it("reports the server allocation measurements with the inference result", async () => {
  const socket = join(tmpdir(), `garden-desk-memory-${process.pid}.sock`);
  const server = completionServer();
  await new Promise<void>((accept) => server.listen(socket, accept));
  const client = new InferenceWorkerClient(
    {
      gpu: { backend: "metal", memoryKind: "unified" },
      async launch() {
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(),
          stderr: new PassThrough(),
          stdin: new PassThrough(),
        });
        return {
          process: child as unknown as NativeWorkerHandle["process"],
          connect: () => createConnection(socket),
          async dispose() {
            child.emit("close", 0);
          },
        };
      },
    },
    "unused",
  );
  try {
    const result = await client.execute({
      request: largeGeneration,
      modelPath: "model.gguf",
      memoryBudgetBytes: 16 * 1024 ** 3,
      timeoutMs: 2_000,
    });
    expect(result).toMatchObject({
      memory: { gpuMemoryBytes: 4096 },
    });
  } finally {
    await client.unload();
    await new Promise<void>((accept) => server.close(() => accept()));
  }
});

function execute(script: string, timeoutMs = 500, signal?: AbortSignal, request = probe) {
  return new InferenceWorkerClient(new ScriptLauncher(script), "unused").execute({
    request,
    modelPath: "unused-model",
    memoryBudgetBytes: 1024,
    timeoutMs,
    ...(signal === undefined ? {} : { signal }),
  });
}

describe("M2 inference worker containment", () => {
  it("contains worker crashes", async () => {
    await expect(execute("process.exit(7)")).rejects.toMatchObject({ code: "worker_crash" });
  });

  it("contains stdin errors when a worker exits before reading a large request", async () => {
    await expect(execute("process.exit(7)", 500, undefined, largeGeneration)).rejects.toMatchObject(
      { code: "worker_crash" },
    );
  });

  it("contains malformed IPC", async () => {
    const script = "process.stdout.write(Buffer.from([0,0,0,1,123]))";
    await expect(execute(script)).rejects.toMatchObject({ code: "malformed_worker_message" });
  });

  it("kills timed-out workers", async () => {
    await expect(execute("setInterval(() => {}, 1000)", 25)).rejects.toMatchObject({
      code: "timeout",
    });
  });

  it("kills cancelled workers", async () => {
    const controller = new AbortController();
    const pending = execute("setInterval(() => {}, 1000)", 500, controller.signal);
    controller.abort();
    await expect(pending).rejects.toSatisfy(
      (error) => error instanceof InferenceWorkerError && error.code === "cancelled",
    );
  });
});

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one transport case keeps its server and cleanup together.
it("uses private HTTP, reuses the server, and cancels a stream before reuse", async () => {
  const socket = join(tmpdir(), `garden-desk-test-${process.pid}.sock`);
  let cancelled = 0;
  let pending = 0;
  let stale = false;
  const server = createServer((req, res) => {
    if (req.url !== "/v1/chat/completions") {
      res.end(
        JSON.stringify({
          ready: true,
          active_requests: pending ? [{ prompt_tokens: 100, generated_tokens: 7 }] : [],
          requests: { cancelled },
          transport: { pending, restarts: 0, status_stale: stale },
          maximum_context_tokens: 32768,
          memory_actual: { allocated_bytes: 4096 },
        }),
      );
      return;
    }
    void text(req).then((body) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "private thought" } }] })}\n\n`,
      );
      if (JSON.parse(body).max_tokens === 1) {
        pending = 1;
        res.once("close", () => {
          cancelled++;
          pending = 0;
        });
        return;
      }
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '{"result":"ok"}' }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 4 }, timings: { prompt_n: 10, prompt_ms: 5, predicted_n: 4, predicted_ms: 8 } })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((accept) => server.listen(socket, accept));
  let launches = 0;
  const launcher: NativeWorkerLauncher = {
    async launch() {
      launches++;
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        stdin: new PassThrough(),
      });
      return {
        process: child as unknown as NativeWorkerHandle["process"],
        connect: () => createConnection(socket),
        async dispose() {
          child.emit("close", 0);
        },
      };
    },
  };
  const client = new InferenceWorkerClient(launcher, "unused");
  const base = { modelPath: "m", modelByteLength: 8e9, memoryBudgetBytes: 2 ** 34, timeoutMs: 2e3 };
  const auto = InferenceWorkerRequestSchema.parse({ ...largeGeneration, contextSize: "auto" });
  const cancel = () => {
    const controller = new AbortController();
    return expect(
      client.execute({
        ...base,
        request: InferenceWorkerRequestSchema.parse({ ...auto, maxTokens: 1 }),
        signal: controller.signal,
        ...(stale && { onThinkingDelta: () => controller.abort() }),
        onContext: (used, capacity) => {
          if (used === 107 && capacity === 32768) controller.abort();
        },
      }),
    ).rejects.toMatchObject({ code: "cancelled" });
  };
  try {
    const result = await client.execute({ ...base, request: auto });
    expect(result).toMatchObject({
      operation: "generate",
      value: { result: "ok" },
      performance: { promptTokens: 10, outputTokens: 4 },
    });
    await cancel();
    await client.execute({ ...base, request: auto });
    expect(cancelled).toBe(1);
    expect(launches).toBe(1);
    stale = true;
    await cancel();
    stale = false;
    await client.execute({ ...base, request: auto });
    expect(launches).toBe(2);
  } finally {
    await client.unload();
    await new Promise<void>((accept) => server.close(() => accept()));
  }
});
