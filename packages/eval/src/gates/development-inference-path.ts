import { join } from "node:path";

const repositoryRoot = process.cwd();

export function developmentInferenceWorkerEntryPath(): string {
  return join(
    repositoryRoot,
    "packages",
    "workers",
    ".generated",
    "development-inference",
    "worker.mjs",
  );
}
