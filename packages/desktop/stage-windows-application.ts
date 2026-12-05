import { copyFile, cp, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { signExecutable } from "./build-signing.js";
import { hashFile } from "./package-compliance.js";
import type { PackageBuildTarget } from "./package-output-cleanup.js";
import { nativeRuntimePackages } from "./src/runtime-package-contract.js";

export async function stageWindowsApplication({
  packageRoot,
  tauriRoot,
  desktopRoot,
}: PackageBuildTarget) {
  await mkdir(packageRoot, { recursive: true });
  const application = join(packageRoot, "Garden Desk.exe");
  const sidecar = join(packageRoot, "garden-desk-core.exe");
  await copyFile(join(tauriRoot, "target/release/garden-desk-desktop.exe"), application);
  const applicationSigningMode = signExecutable(application);
  await copyFile(join(tauriRoot, "binaries/garden-desk-core-x86_64-pc-windows-msvc.exe"), sidecar);
  const resources = join(packageRoot, "resources/core");
  await cp(join(tauriRoot, "resources/core"), resources, { recursive: true });
  await mkdir(join(packageRoot, "assets/fonts"), { recursive: true });
  await copyFile(
    join(desktopRoot, "../../assets/fonts/LICENSE.txt"),
    join(packageRoot, "assets/fonts/LICENSE.txt"),
  );
  const record = {
    schemaVersion: 1,
    format: "windows-portable-directory",
    architecture: process.arch,
    applicationSigningMode,
    application: { file: basename(application), sha256: await hashFile(application) },
    sidecar: { file: basename(sidecar), sha256: await hashFile(sidecar) },
    resources: {
      manifestSha256: await hashFile(join(resources, "resource-manifest.json")),
      inferenceRuntimes: nativeRuntimePackages(),
    },
  };
  await writeFile(
    join(packageRoot, "windows-package.json"),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}
