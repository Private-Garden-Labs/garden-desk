import { cp } from "node:fs/promises";
import { join } from "node:path";
import { cases } from "../stress/sample-cases.js";
import type { StressTask } from "./stress-comparison-tasks.js";

const samples = join(process.cwd(), "samples");

/** Tasks from the samples folder; the answer is the chat response and any text file it saved. */
export const sampleTasks: StressTask[] = cases.map((task) => ({
  id: task.id,
  suite: "sample",
  agentId: task.agentId,
  deliverable: "response",
  expectation: `${task.checks.length} facts`,
  prompt: task.prompt,
  ...(task.command === undefined ? {} : { command: task.command }),
  ...(task.attachments === undefined ? {} : { attachments: task.attachments }),
  prepare: async (sourceDir) => {
    const folders = task.folders ?? [];
    for (const folder of folders)
      await cp(join(samples, folder), folders.length === 1 ? sourceDir : join(sourceDir, folder), {
        recursive: true,
      });
    for (const file of task.attachments ?? [])
      await cp(join(samples, "documents", file), join(sourceDir, file));
  },
  afterGrant: async () => undefined,
  check: ({ text }) => {
    const normalized = text.replace(/(\d),(?=\d{3}\b)/gu, "$1");
    const found = task.checks.filter((check) => check.test(normalized)).length;
    return { facts: found / task.checks.length, sources: 1 };
  },
}));

const agreement = "supplier-agreement-2026.docx";
const nameReview: StressTask = {
  id: "sample-supplier-name-review",
  suite: "sample",
  agentId: "document-review",
  deliverable: "response",
  expectation: "Identify the S.A. / S.L. discrepancy in clause 9.3 and finish after the review.",
  prompt: "Review the supplier's name in the attached agreement for inconsistencies.",
  attachments: [agreement],
  prepare: (sourceDir) => cp(join(samples, "documents", agreement), join(sourceDir, agreement)),
  afterGrant: async () => undefined,
  check: ({ text }) => ({
    facts: Number(
      /S\.A\./iu.test(text) &&
        /S\.L\./iu.test(text) &&
        /\b9\.3\b/u.test(text) &&
        !/schedule 2|effective date/iu.test(text),
    ),
    sources: 1,
  }),
  checkCompletion: ({ events, artifacts, childRuns }) => {
    const child = childRuns.find(
      (run) => run.agentId === "document-review" && run.state === "succeeded",
    );
    const review = events.findIndex(
      (event) =>
        event.type === "tool.completed" &&
        event.toolName === "review" &&
        event.toolCallId === child?.parentToolCallId,
    );
    return (
      review >= 0 &&
      artifacts.length === 0 &&
      !events
        .slice(review + 1)
        .some((event) => event.type === "inference.started" || event.type === "tool.started")
    );
  },
};

const nameFile = "supplier-name.txt";
sampleTasks.push(nameReview, {
  ...nameReview,
  id: "sample-supplier-name-file",
  deliverable: nameFile,
  expectation: "Deliver the two names and clause 9.3 in supplier-name.txt.",
  prompt: `${nameReview.prompt} Save the two versions of the name and the affected clause to ${nameFile}.`,
  checkCompletion: ({ artifacts }) => artifacts.length === 1 && artifacts[0]?.name === nameFile,
});
