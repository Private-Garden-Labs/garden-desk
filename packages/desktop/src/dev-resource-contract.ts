import { join } from "node:path";

interface DevelopmentResourceContract {
  inputRoots: string[];
  requiredOutputs: string[];
}

function commonInputs(desktopRoot: string, repositoryRoot: string): string[] {
  return [
    join(repositoryRoot, "pnpm-lock.yaml"),
    join(repositoryRoot, "assets", "inference-runtime.json"),
    join(repositoryRoot, "assets", "models.json"),
    join(repositoryRoot, "assets", "licenses", "flatbuffers-LICENSE.txt"),
    join(repositoryRoot, "packages", "shared", "src"),
    join(repositoryRoot, "packages", "core", "package.json"),
    join(repositoryRoot, "packages", "core", "src"),
    join(repositoryRoot, "prompts"),
    join(repositoryRoot, "packages", "workers", "package.json"),
    join(repositoryRoot, "packages", "workers", "src"),
    join(repositoryRoot, "packages", "workers", "images", "build.ts"),
    join(repositoryRoot, "packages", "workers", "images", "capabilities.ts"),
    join(repositoryRoot, "packages", "workers", "images", "manifest.json"),
    join(repositoryRoot, "packages", "workers", "images", "agent"),
    join(repositoryRoot, "packages", "workers", "images", "buildroot-external"),
    join(desktopRoot, "package.json"),
    join(desktopRoot, "build-sidecar.ts"),
    join(desktopRoot, "build-signing.ts"),
    join(desktopRoot, "package-resources.ts"),
    join(desktopRoot, "package-image-resources.ts"),
    join(desktopRoot, "package-compliance.ts"),
    join(desktopRoot, "src", "dev-resource-progress.ts"),
    join(desktopRoot, "src", "package-resource-contract.ts"),
    join(desktopRoot, "src", "resource-hashes.ts"),
    join(desktopRoot, "src", "runtime-package-contract.ts"),
  ];
}

function commonOutputs(resourcesRoot: string): string[] {
  return [
    join(resourcesRoot, "resource-manifest.json"),
    join(resourcesRoot, "workers", "images", "agent", "manifest.json"),
    join(resourcesRoot, "prompts", "agents", "primary.md"),
    join(resourcesRoot, "prompts", "skills", "terminal-commands", "SKILL.md"),
  ];
}

function guestOutputs(resourcesRoot: string, architecture: string, kernel: string): string[] {
  const artifactsRoot = join(
    resourcesRoot,
    "workers",
    "images",
    ".generated",
    "agent",
    "artifacts",
    architecture,
  );
  return [join(artifactsRoot, kernel), join(artifactsRoot, "rootfs.cpio")];
}

function macHelperInputs(root: string): string[] {
  return [
    join(root, "build.ts"),
    join(root, "Package.resolved"),
    join(root, "Package.swift"),
    join(root, "Sources"),
    join(root, "garden-desk-vz-helper.entitlements.plist"),
  ];
}

function macContract(
  desktopRoot: string,
  repositoryRoot: string,
  resourcesRoot: string,
): DevelopmentResourceContract {
  return {
    inputRoots: [
      ...commonInputs(desktopRoot, repositoryRoot),
      ...macHelperInputs(join(repositoryRoot, "packages", "workers", "native", "macos-vz-helper")),
      join(repositoryRoot, "packages", "eval", ".generated", "inference", "archives"),
    ],
    requiredOutputs: [
      ...commonOutputs(resourcesRoot),
      join(resourcesRoot, "inference", "macos-arm64", "engine", "splash"),
      join(resourcesRoot, "inference", "macos-arm64", "encoder.py"),
      join(resourcesRoot, "inference", "macos-arm64", "splash-server.py"),
      join(resourcesRoot, "workers", "garden-desk-vz-helper"),
      ...guestOutputs(resourcesRoot, "aarch64", "Image"),
      join(desktopRoot, "src-tauri", "binaries", "garden-desk-core-aarch64-apple-darwin"),
    ],
  };
}

export function developmentResourceContract(
  desktopRoot: string,
  repositoryRoot: string,
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
): DevelopmentResourceContract {
  const resourcesRoot = join(desktopRoot, "src-tauri", "resources", "core");
  if (platform === "darwin" && architecture === "arm64") {
    return macContract(desktopRoot, repositoryRoot, resourcesRoot);
  }
  throw new Error("Unsupported Garden Desk desktop development target.");
}
