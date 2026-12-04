import {
  type ChatGenerationRequest,
  ChatGenerationRequestSchema,
  StructuredGenerationRequestSchema,
} from "@gardendesk/shared";
import { describe, expect, it } from "vitest";
import { chatBody } from "./server-chat.js";
import { serverArguments } from "./server-runtime.js";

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
  expect(chatBody(chat("medium"), {})).toMatchObject({
    preserve_thinking: false,
    reasoning_effort: "medium",
  });
  for (const thinking of ["medium", "xhigh", "none"] as const)
    expect(Object.keys(chatBody(chat(thinking), {}))).not.toContain("thinking_budget_tokens");
  expect(chatBody(chat("none"), {}).reasoning_effort).toBe("none");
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
  expect(chatBody(chat("medium"), {})).toMatchObject({
    temperature: 1,
    top_p: 0.95,
    top_k: 20,
    min_p: 0,
    presence_penalty: 0,
  });
  expect(chatBody(chat("none"), {})).toMatchObject({
    temperature: 0.7,
    top_p: 0.8,
    presence_penalty: 1.5,
  });
  const structured = StructuredGenerationRequestSchema.parse({ ...request, contextSize: "auto" });
  expect(chatBody(structured, {}).temperature).toBe(0);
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
    const args = serverArguments(placement ? { ...input, placement } : input);
    expect(args[args.indexOf("--expert-memory") + 1]).toBe(experts);
    expect(args[args.indexOf("--ple-memory") + 1]).toBe(table);
  }
});
