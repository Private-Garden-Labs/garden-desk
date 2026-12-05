import { join } from "node:path";

const repositoryRoot = process.cwd();

export function developmentAgentHelperPath(): string {
  return join(
    repositoryRoot,
    "packages/workers/native",
    process.platform === "win32"
      ? "windows-hcs-helper/.generated/garden-desk-hcs-helper.exe"
      : "macos-vz-helper/.generated/garden-desk-vz-helper",
  );
}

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
