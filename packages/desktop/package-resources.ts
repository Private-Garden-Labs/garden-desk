import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, copyFile, cp, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { signExecutable } from "./build-signing.js";
import { writePackageCompliance, writePackageIdentity } from "./package-compliance.js";
import { installRuntimeResources } from "./package-image-resources.js";
import { reportDevelopmentResourceStage } from "./src/dev-resource-progress.js";
import { packagedMigrationNames } from "./src/package-resource-contract.js";
import type { ResourceHashes } from "./src/resource-hashes.js";

const desktopRoot = fileURLToPath(new URL(".", import.meta.url));
const repositoryRoot = resolve(desktopRoot, "../..");
const resourcesRoot = join(desktopRoot, "src-tauri", "resources", "core");
const inferenceRoot = join(resourcesRoot, "inference");
const workerResourcesRoot = join(resourcesRoot, "workers");
const workersNativeRoot = join(repositoryRoot, "packages/workers/native");

export type { ResourceHashes } from "./src/resource-hashes.js";

function run(command: string, args: string[]): void {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "pipe" });
  if (result.status === 0) return;
  const detail = result.error?.message ?? result.stderr ?? result.stdout ?? "unknown failure";
  throw new Error(`${command} failed: ${detail}`);
}

function runPnpm(args: string[]): void {
  const pnpm = process.env.npm_execpath;
  if (pnpm === undefined) throw new Error("pnpm must invoke the desktop resource build.");
  run(process.execPath, [pnpm, "--dir", repositoryRoot, ...args]);
}

async function sha256(path: string): Promise<string> {
  const digest = createHash("sha256");
  await new Promise<void>((accept, reject) => {
    const input = createReadStream(path);
    input.on("data", (chunk) => digest.update(chunk));
    input.once("error", reject);
    input.once("end", accept);
  });
  return digest.digest("hex");
}

async function installAgentImage(): Promise<
  Pick<ResourceHashes, "agentKernel" | "agentInitramfs">
> {
  const architecture = "aarch64";
  const kernelName = "Image";
  reportDevelopmentResourceStage("agentImage");
  const imageSource = join(repositoryRoot, "packages/workers/images");
  const imageDestination = join(workerResourcesRoot, "images");
  const artifactDestination = join(imageDestination, ".generated/agent/artifacts", architecture);
  await mkdir(join(imageDestination, "agent"), { recursive: true });
  await mkdir(artifactDestination, { recursive: true });
  await copyFile(
    join(imageSource, "agent/manifest.json"),
    join(imageDestination, "agent/manifest.json"),
  );
  await copyFile(
    join(imageSource, "agent/capabilities.json"),
    join(imageDestination, "agent/capabilities.json"),
  );
  const kernel = join(artifactDestination, kernelName);
  const initramfs = join(artifactDestination, "rootfs.cpio");
  const artifactSource = join(imageSource, ".generated/agent/artifacts", architecture);
  await copyFile(join(artifactSource, kernelName), kernel);
  await copyFile(join(artifactSource, "rootfs.cpio"), initramfs);
  const hashes = { agentKernel: await sha256(kernel), agentInitramfs: await sha256(initramfs) };
  const manifest = JSON.parse(await readFile(join(imageSource, "agent/manifest.json"), "utf8")) as {
    outputs: Record<string, { kernelSha256: string; initramfsSha256: string }>;
  };
  const expected = manifest.outputs[architecture];
  if (
    expected?.kernelSha256 !== hashes.agentKernel ||
    expected.initramfsSha256 !== hashes.agentInitramfs
  ) {
    throw new Error(`Packaged ${architecture} guest image does not match its manifest.`);
  }
  return hashes;
}

async function installMacAgentResources(): Promise<
  Pick<ResourceHashes, "agentHelper" | "agentHelperSignature" | "agentKernel" | "agentInitramfs">
> {
  reportDevelopmentResourceStage("agentHelper");
  runPnpm(["workers:macos:build"]);
  await mkdir(workerResourcesRoot, { recursive: true });
  const helper = join(workerResourcesRoot, "garden-desk-vz-helper");
  await copyFile(
    join(workersNativeRoot, "macos-vz-helper/.generated/garden-desk-vz-helper"),
    helper,
  );
  await chmod(helper, 0o755);
  const agentHelperSignature = signExecutable(
    helper,
    join(workersNativeRoot, "macos-vz-helper/garden-desk-vz-helper.entitlements.plist"),
  );
  return {
    agentHelper: await sha256(helper),
    agentHelperSignature,
    ...(await installAgentImage()),
  };
}

export async function installResources(
  identity: { executableSha256: string; signingMode: string },
  targetTriple: string,
): Promise<ResourceHashes> {
  const promptResources = join(resourcesRoot, "prompts");
  await rm(promptResources, { force: true, recursive: true });
  await cp(join(repositoryRoot, "prompts"), promptResources, { recursive: true });
  const migrations: Record<string, string> = {};
  for (const name of packagedMigrationNames) {
    const source = join(repositoryRoot, "packages/core/src/workspace/migrations", name);
    const destination = join(resourcesRoot, "migrations", name);
    await copyFile(source, destination);
    migrations[name] = await sha256(destination);
  }
  const productBuild = !process.argv.includes("--check");
  if (productBuild) await installRuntimeResources(inferenceRoot);
  const productResources = productBuild ? await installMacAgentResources() : {};
  await writePackageIdentity(resourcesRoot, {
    schemaVersion: 1,
    targetTriple,
    sidecar: identity,
    resources: { migrations, ...productResources },
  });
  if (productBuild) reportDevelopmentResourceStage("manifest");
  const resourceManifest = productBuild
    ? await writePackageCompliance(
        resourcesRoot,
        join(workerResourcesRoot, "images/agent/manifest.json"),
      )
    : undefined;
  return {
    migrations,
    ...productResources,
    ...(resourceManifest === undefined ? {} : { resourceManifest }),
  };
}
