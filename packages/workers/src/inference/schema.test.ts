import {
  type ChatGenerationRequest,
  ChatGenerationRequestSchema,
  StructuredGenerationRequestSchema,
} from "@gardendesk/shared";
import { describe, expect, it } from "vitest";
import { runtimeAdapters, serverArguments } from "./runtime-adapter.js";
import { chatBody } from "./server-chat.js";

const request = {
  protocolVersion: 2,
  requestId: "00000000-0000-4000-8000-000000000000",
  jobId: "00000000-0000-4000-8000-000000000001",
  operation: "generate",
  modelId: "qwen3.8-27b-ud-iq4_xs",
  prompt: "Respond.",
  jsonSchema: { type: "object" },
  maxTokens: 1,
} as const;

describe("generation context contract", () => {
  it("accepts automatic context and the product maximum", () => {
    expect(
      StructuredGenerationRequestSchema.safeParse({ ...request, contextSize: "auto" }).success,
    ).toBe(true);
    expect(
      StructuredGenerationRequestSchema.safeParse({ ...request, contextSize: 131_072 }).success,
    ).toBe(true);
  });

  it("rejects explicit generation context above the product maximum", () => {
    expect(
      StructuredGenerationRequestSchema.safeParse({ ...request, contextSize: 131_073 }).success,
    ).toBe(false);
  });
});

it("sends the selected thinking level as the reasoning effort without a thinking budget", () => {
  const chat = (thinking: ChatGenerationRequest["thinking"]) =>
    ChatGenerationRequestSchema.parse({
      ...request,
      operation: "chat",
      prompt: undefined,
      jsonSchema: undefined,
      contextSize: "auto",
      messages: [{ role: "user", text: "Respond." }],
      tools: [],
      temperature: 0,
      thinking,
    });
  expect(chatBody(chat("auto"), {})).not.toHaveProperty("reasoning_effort");
  for (const thinking of ["none", "low", "medium", "high", "xhigh"] as const) {
    const body = chatBody(chat(thinking), {});
    expect(body).toMatchObject({ preserve_thinking: false, reasoning_effort: thinking });
    expect(body).not.toHaveProperty("thinking_budget_tokens");
  }
});

it("uses the model card sampling values", () => {
  const chat = (thinking: ChatGenerationRequest["thinking"]) =>
    ChatGenerationRequestSchema.parse({
      ...request,
      operation: "chat",
      prompt: undefined,
      jsonSchema: undefined,
      contextSize: "auto",
      messages: [{ role: "user", text: "Respond." }],
      tools: [],
      temperature: 1,
      thinking,
    });
  const common = { top_k: 20, min_p: 0, repetition_penalty: 1 };
  for (const effort of ["auto", "low", "medium", "high", "xhigh"] as const) {
    expect(chatBody(chat(effort), {})).toMatchObject({
      ...common,
      temperature: 1,
      top_p: 0.95,
      presence_penalty: 0,
    });
  }
  const off = {
    ...common,
    temperature: 0.7,
    top_p: 0.8,
    presence_penalty: 1.5,
    reasoning_effort: "none",
  };
  expect(chatBody(chat("none"), {})).toMatchObject(off);
  const structured = StructuredGenerationRequestSchema.parse({ ...request, contextSize: "auto" });
  expect(chatBody(structured, {})).toMatchObject(off);
});

it("lets Splash size the expert cache within a 24 GiB Mac's 18 GiB inference budget", () => {
  const args = serverArguments(
    { modelPath: "model.gguf", contextTokens: "auto", memoryBudgetBytes: 18 * 1024 ** 3 },
    runtimeAdapters.splash,
  );
  expect(args[args.indexOf("--expert-memory") + 1]).toBe("auto");
  expect(args[args.indexOf("--ple-memory") + 1]).toBe("256M");
});

it("keeps Basalt experts file-backed by default on a 32 GiB Windows host", () => {
  const args = serverArguments(
    { modelPath: "model.basalt", contextTokens: "auto", memoryBudgetBytes: 24 * 1024 ** 3 },
    runtimeAdapters.basalt,
  );
  expect(args).toContain("--mmap-experts");
  expect(args).not.toContain("--resident-cpu-experts");
});

it("backs the advertised Basalt context before sizing the expert cache", () => {
  const args = serverArguments(
    { modelPath: "model.basalt", contextTokens: "auto", memoryBudgetBytes: 24 * 1024 ** 3 },
    runtimeAdapters.basalt,
  );
  expect(args[args.indexOf("--kv-resident") + 1]).toBe(args[args.indexOf("--max-context") + 1]);
});

it("applies the two saved memory settings independently", () => {
  const input = {
    modelPath: "model.gguf",
    contextTokens: 32768,
    memoryBudgetBytes: 36 * 1024 ** 3,
  };
  for (const [placement, experts, table] of [
    [undefined, "off", "256M"],
    [{ expertsInRam: false, ngramOnSsd: true }, "auto", "256M"],
    [{ expertsInRam: true, ngramOnSsd: false }, "off", "off"],
    [{ expertsInRam: false, ngramOnSsd: false }, "auto", "off"],
  ] as const) {
    const launch = placement ? { ...input, placement } : input;
    const args = serverArguments(launch, runtimeAdapters.splash);
    expect(args[args.indexOf("--expert-memory") + 1]).toBe(experts);
    expect(args[args.indexOf("--ple-memory") + 1]).toBe(table);
    const basalt = serverArguments(launch, runtimeAdapters.basalt);
    expect(basalt.includes("--resident-cpu-experts")).toBe(placement?.expertsInRam ?? true);
    expect(basalt[basalt.indexOf("--expert-cache") + 1]).toBe("auto");
    expect(basalt[basalt.indexOf("--ple-io") + 1]).toBe(
      (placement?.ngramOnSsd ?? true) ? "direct" : "ram",
    );
  }
});
