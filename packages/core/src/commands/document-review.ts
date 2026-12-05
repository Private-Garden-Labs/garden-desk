import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import {
  type AgentRunResult,
  type ChatGenerationResult,
  DEFAULT_THINKING_LEVEL,
  INFERENCE_PROFILE,
  JobIdSchema,
} from "@gardendesk/shared";
import { currentTimeContext, withCurrentTimeContext } from "../agent/chat-current-time.js";
import { replyLanguagePrompt, withLawDisclaimer } from "../agent/chat-initial-messages.js";
import type { ChatAgentInput, ChatAttachmentInput } from "../agent/chat-loop-input.js";
import { streamCallbacks } from "../agent/chat-streaming.js";
import { isSuccessfulExecution } from "../agent/execution-success.js";
import { editSource } from "../agent/generic-edit-source.js";
import type { ChatInput, InferenceService } from "../runtime/inference.js";
import { inferenceFailureCode } from "../runtime/inference-errors.js";
import type { CommandInvocation } from "./library.js";
import { reviewExtractionSource } from "./review-extraction.js";
import { REVIEW_SCHEMA, type Review, renderReview } from "./review-findings.js";

const LAW_SEARCH_PHRASES = 30;
const REPORT_DIRECTORY = ".garden-desk-tools";

async function runGuestPython(
  input: ChatAgentInput,
  path: string,
  source: string,
  summaries: { started: string; completed: string },
) {
  input.onEvent?.("execution.started", summaries.started, { language: "python", source });
  const result = await input.executor.execute({ language: "python", path, source }, input.signal);
  input.onEvent?.("execution.completed", summaries.completed, {
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    termination: result.termination,
  });
  return result;
}

async function extractDocument(
  input: ChatAgentInput,
  attachment: Pick<ChatAttachmentInput, "path" | "displayName">,
  directory: string,
) {
  const source = reviewExtractionSource(
    attachment.path,
    `/workspace/${directory}/review-extracted.txt`,
  );
  const result = await runGuestPython(input, `${directory}/review-extract.py`, source, {
    started: "Extracting document text.",
    completed: "Document extraction finished.",
  });
  if (!isSuccessfulExecution(result)) throw new Error("agent_review_extraction_failed");
  if (result.stdoutTruncated) throw new Error("worker_input_limit_exceeded");
  if (!result.stdout.trim()) throw new Error("agent_review_extraction_failed");
  return { attachment, result };
}

async function writeReport(input: ChatAgentInput, displayName: string, markdown: string) {
  const path = `Review - ${posix.parse(displayName).name}.md`;
  const source = editSource("write", {
    path: `/workspace/${path}`,
    content: Buffer.from(markdown, "utf8").toString("base64"),
  });
  const result = await runGuestPython(input, `${REPORT_DIRECTORY}/review-report.py`, source, {
    started: "Saving the review report.",
    completed: "Review report saved.",
  });
  if (!isSuccessfulExecution(result)) throw new Error("agent_review_report_failed");
  return { path, result };
}

function reviewResponse(result: ChatGenerationResult): Review {
  if (result.toolCalls.length > 0) throw new Error("agent_review_tools_unavailable");
  if (result.stopReason === "maxTokens") throw new Error("agent_generation_limit");
  if (!result.text.trim()) throw new Error("agent_empty_response");
  return JSON.parse(result.text) as Review;
}

function reviewFailure(error: unknown): unknown {
  return inferenceFailureCode(error) === "invalid_argument"
    ? new Error("agent_review_input_unsupported")
    : error;
}

function reviewStreams(input: ChatAgentInput) {
  let titleHandled = false;
  let prefix = "";
  const finishTitle = (text: string) => {
    if (titleHandled) return;
    const title = /^\s*\{\s*"title"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(text)?.[1];
    if (title === undefined) return;
    titleHandled = true;
    const heading = (JSON.parse(title) as string).replace(/\s+/gu, " ").trim();
    input.onSessionTitle?.(`Review ${heading}`.slice(0, 60));
  };
  return {
    finishTitle,
    streams: {
      ...streamCallbacks(input, "chat"),
      onResponseDelta(delta: string) {
        if (titleHandled) return;
        prefix += delta;
        finishTitle(prefix);
      },
    },
  };
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: keep one inference call paired with its trace outcome and cleanup.
async function generateReview(
  input: ChatAgentInput,
  chat: InferenceService["chat"],
  request: Parameters<InferenceService["chat"]>[0],
) {
  const identity = { requestId: randomUUID(), jobId: JobIdSchema.parse(randomUUID()) };
  const trace = input.trace;
  const turnId = await trace?.store.begin(trace.runId, "final_response", {
    input: request,
    ...identity,
  });
  let received = false;
  const stream = reviewStreams(input);
  try {
    const result = await chat(request, input.signal, stream.streams, identity);
    received = true;
    input.signal?.throwIfAborted();
    stream.finishTitle(result.text);
    if (turnId !== undefined) {
      await trace?.store.captureResponse(
        turnId,
        {
          text: result.text,
          toolCalls: result.toolCalls,
          stopReason: result.stopReason,
        },
        result.memory.contextSizeTokens,
      );
    }
    const review = reviewResponse(result);
    if (turnId !== undefined) trace?.store.recordOutcome(turnId, "accepted_response");
    return { result, review };
  } catch (error) {
    if (turnId !== undefined)
      trace?.store.recordOutcome(
        turnId,
        input.signal?.aborted ? "cancelled" : received ? "invalid_response" : "inference_failed",
      );
    throw reviewFailure(error);
  } finally {
    input.onThinking?.(null);
  }
}

async function lawSearchPhrases(
  input: ChatAgentInput,
  chat: InferenceService["chat"],
  request: ChatInput,
): Promise<string[]> {
  input.onEvent?.("inference.started", "Finding the law that applies.");
  const result = await chat(
    request,
    input.signal,
    input.onContext ? { onContext: input.onContext } : {},
    { requestId: randomUUID(), jobId: JobIdSchema.parse(randomUUID()) },
  ).catch((error: unknown) => {
    throw reviewFailure(error);
  });
  const capacity = result.memory.contextSizeTokens;
  if (capacity !== undefined) input.onContext?.(result.contextUsedTokens, capacity, true);
  try {
    const phrases: unknown = JSON.parse(
      result.text.slice(result.text.indexOf("["), result.text.lastIndexOf("]") + 1),
    );
    return Array.isArray(phrases)
      ? phrases.filter((phrase) => typeof phrase === "string").slice(0, LAW_SEARCH_PHRASES)
      : [];
  } catch {
    return [];
  }
}

async function packagedLaw(
  input: ChatAgentInput,
  chat: InferenceService["chat"],
  settings: Omit<ChatInput, "messages">,
  text: string,
) {
  const laws = input.laws;
  if (laws === undefined) return undefined;
  const phrases = await lawSearchPhrases(input, chat, {
    ...settings,
    thinking: "none",
    maxTokens: Math.min(settings.maxTokens, 1_024),
    messages: [
      { role: "system", text: input.systemPrompt("law-search-phrases") },
      { role: "user", text: JSON.stringify({ jurisdiction: laws.name, extractedText: text }) },
    ],
  });
  return {
    jurisdiction: laws.name,
    currentAsOf: laws.currentAsOf,
    packagedLaw: await laws.forDocument(text, phrases, input.signal),
  };
}

export async function runDocumentReview(
  command: CommandInvocation,
  input: ChatAgentInput,
  chat: InferenceService["chat"],
): Promise<AgentRunResult> {
  const attachment = input.attachments?.[0];
  if (input.attachments?.length !== 1 || attachment === undefined) {
    throw new Error("agent_review_attachment_required");
  }
  const result = await reviewDocument(command, input, chat, {
    attachment,
    directory: REPORT_DIRECTORY,
  });
  completeReview(input, result.response);
  const report = await writeReport(input, attachment.displayName, result.response);
  const executions = [...result.executions, report.result];
  return { ...result, artifacts: [report.path], executions, guestExecutions: executions.length };
}

export function completeReview(input: ChatAgentInput, response: string): void {
  input.onResponse?.(response);
  input.onEvent?.("assistant.completed", "Review completed.");
}

export async function reviewDocument(
  command: CommandInvocation,
  input: ChatAgentInput,
  chat: InferenceService["chat"],
  source: { attachment: Pick<ChatAttachmentInput, "path" | "displayName">; directory: string },
): Promise<AgentRunResult> {
  const extracted = await extractDocument(input, source.attachment, source.directory);
  input.signal?.throwIfAborted();
  const settings = {
    modelId: input.modelId,
    contextSize: input.contextTokens,
    maxTokens:
      input.contextTokens === "auto" ? INFERENCE_PROFILE.defaultContextTokens : input.contextTokens,
    temperature: 1,
    thinking: input.thinking ?? DEFAULT_THINKING_LEVEL,
    tools: [],
  };
  const law = await packagedLaw(input, chat, settings, extracted.result.stdout);
  const request = {
    ...settings,
    jsonSchema: REVIEW_SCHEMA,
    messages: withCurrentTimeContext(
      [
        { role: "system", text: [command.body, ...replyLanguagePrompt(input)].join("\n\n") },
        {
          role: "user",
          text: command.arguments || input.systemPrompt("document-review-request"),
        },
        {
          role: "user",
          text: JSON.stringify({
            source: extracted.attachment.displayName,
            extractedText: extracted.result.stdout,
            ...law,
          }),
        },
      ],
      currentTimeContext(input.systemPrompt("current-time")),
    ),
  };
  input.onEvent?.("inference.started", "Reviewing the extracted text.");
  const { result, review } = await generateReview(input, chat, request);
  const response = withLawDisclaimer(input, renderReview(review, input.laws?.citations() ?? []));
  const allocated = result.memory.contextSizeTokens;
  if (allocated !== undefined) input.onContext?.(result.contextUsedTokens, allocated, true);
  return {
    response,
    artifacts: [],
    executions: [extracted.result],
    guestExecutions: 1,
    inference: result.performance,
  };
}
