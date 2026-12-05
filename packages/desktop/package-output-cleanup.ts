import { rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export type PackageProfile = "debug" | "release";

export interface PackageBuildTarget {
  desktopRoot: string;
  packageRoot: string;
  profile: PackageProfile;
  tauriRoot: string;
}

function macPackageRoot(tauriRoot: string, profile: PackageProfile): string {
  return join(tauriRoot, "target", profile, "bundle", "macos", "Garden Desk.app");
}

export function packageBuildTarget(
  desktopRoot: string,
  platform: NodeJS.Platform,
  architecture: string,
  tauriArguments: string[],
): PackageBuildTarget | undefined {
  if (tauriArguments[0] !== "build") return undefined;
  const tauriRoot = join(desktopRoot, "src-tauri");
  const profile = tauriArguments.includes("--debug") ? "debug" : "release";
  if (platform === "win32" && architecture === "x64" && profile === "release") {
    return {
      desktopRoot,
      packageRoot: join(tauriRoot, "target/release/bundle/windows/Garden Desk"),
      profile,
      tauriRoot,
    };
  }
  if (platform === "darwin" && architecture === "arm64") {
    if (tauriArguments.includes("--no-bundle")) return undefined;
    return {
      desktopRoot,
      packageRoot: macPackageRoot(tauriRoot, profile),
      profile,
      tauriRoot,
    };
  }
  return undefined;
}

function backupRoot(target: PackageBuildTarget): string {
  return `${target.packageRoot}.previous`;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function preparePackageBuild(target: PackageBuildTarget): Promise<boolean> {
  const backup = backupRoot(target);
  if (await exists(backup)) {
    if (await exists(target.packageRoot)) {
      throw new Error(`Previous package backup requires recovery: ${backup}`);
    }
    return true;
  }
  if (!(await exists(target.packageRoot))) return false;
  await rename(target.packageRoot, backup);
  return true;
}

export async function rollbackPackageBuild(
  target: PackageBuildTarget,
  backupCreated: boolean,
): Promise<void> {
  await rm(target.packageRoot, { force: true, recursive: true });
  if (backupCreated) await rename(backupRoot(target), target.packageRoot);
}

export async function completePackageBuild(target: PackageBuildTarget): Promise<void> {
  await rm(backupRoot(target), { force: true, recursive: true });
}
