import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { copyFile, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import manifest from "../../assets/inference-runtime.json" with { type: "json" };
import basalt from "../../assets/windows-basalt-runtime.json" with { type: "json" };
import { signExecutable, windowsSignatureValid } from "./build-signing.js";
import { hashFile } from "./package-compliance.js";
import { stageWindowsBasalt } from "./package-windows-basalt.js";
import { reportDevelopmentResourceStage } from "./src/dev-resource-progress.js";

const repositoryRoot = resolve(import.meta.dirname, "../..");
export const inferenceRoot = join(repositoryRoot, "packages/eval/.generated/inference");
export const archiveRoot = join(inferenceRoot, "archives");

const vendor = manifest.platforms["macos-arm64"];
type RuntimeArchive = Pick<typeof vendor, "archive" | "byteLength" | "sha256" | "url">;
export const runtimeArchives =
  process.platform === "win32" ? [basalt.source, ...basalt.archives] : [vendor, ...vendor.wheels];

export async function archiveMatches(archive: RuntimeArchive, path: string): Promise<boolean> {
  const file = statSync(path, { throwIfNoEntry: false });
  return file?.size === archive.byteLength && (await hashFile(path)) === archive.sha256;
}

async function extract(
  archive: RuntimeArchive,
  destination: string,
  args: string[],
): Promise<void> {
  const path = join(archiveRoot, archive.archive);
  if (!(await archiveMatches(archive, path))) {
    throw new Error(`Invalid or missing ${archive.archive}. Run pnpm inference:fetch.`);
  }
  const result = spawnSync("tar", ["-xf", path, "-C", destination, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || "inference_archive_extract_failed");
}

export async function stageRuntime(destination: string): Promise<void> {
  if (process.platform === "win32") return stageWindowsBasalt(destination, archiveRoot);
  await mkdir(destination, { recursive: true });
  await extract(vendor, destination, ["--strip-components", "1", "--exclude", "*.exe"]);
  // Tauri resources must also work in output directories that do not preserve symbolic links.
  for (const entry of await readdir(destination, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = join(entry.parentPath, entry.name);
    const target = await realpath(link);
    await rm(link);
    await copyFile(target, link);
  }
  const sitePackages = join(destination, "python/lib/python3.13/site-packages");
  for (const wheel of vendor.wheels) {
    await extract(wheel, sitePackages, ["--exclude", "*.onnx"]);
  }
  await copyFile(
    join(repositoryRoot, "assets/licenses/flatbuffers-LICENSE.txt"),
    join(destination, "flatbuffers-LICENSE.txt"),
  );
  for (const name of ["encoder.py", "splash-server.py"]) {
    await copyFile(
      join(repositoryRoot, "packages/workers/src/inference", name),
      join(destination, name),
    );
  }
}

function signWindowsRuntime(destination: string): void {
  for (const name of ["bin/basalt.exe", "python/python.exe"]) {
    const path = join(destination, name);
    if (!windowsSignatureValid(path)) signExecutable(path);
  }
}

export async function installRuntimeResources(destinationRoot: string): Promise<void> {
  reportDevelopmentResourceStage("inferenceRuntime");
  const destination = join(
    destinationRoot,
    process.platform === "win32" ? "windows-basalt-x64" : "macos-arm64",
  );
  await stageRuntime(destination);
  if (process.platform === "win32") return signWindowsRuntime(destination);
  if (process.env.APPLE_SIGNING_IDENTITY !== undefined) {
    for (const name of await readdir(destination, { recursive: true })) {
      if (
        name.endsWith(".so") ||
        name.endsWith(".dylib") ||
        ["engine/splash", "python/bin/python3", "python/bin/python3.13"].includes(name)
      ) {
        signExecutable(join(destination, name));
      }
    }
  }
}
