import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type PackageBuildTarget,
  packageBuildTarget,
  preparePackageBuild,
  rollbackPackageBuild,
} from "../package-output-cleanup.js";
import { prepareDevelopmentRuntimeOutput } from "../prepare-dev-runtime.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

async function macTarget(profile: "debug" | "release"): Promise<PackageBuildTarget> {
  const root = await mkdtemp(join(tmpdir(), "garden-desk-package-cleanup-"));
  roots.push(root);
  const target = packageBuildTarget(
    join(root, "packages", "desktop"),
    "darwin",
    "arm64",
    profile === "debug" ? ["build", "--debug"] : ["build"],
  );
  if (target === undefined) throw new Error("Expected macOS package target.");
  return target;
}

it("replaces the development runtime without overwriting a loaded executable", async () => {
  const target = await macTarget("debug");
  const relative = join("resources", "core", "inference", "macos-arm64");
  const source = join(target.tauriRoot, relative);
  const destination = join(target.tauriRoot, "target", "debug", relative);
  await mkdir(source, { recursive: true });
  await mkdir(destination, { recursive: true });
  await writeFile(join(source, "splash"), "new runtime");
  await writeFile(join(destination, "splash"), "loaded runtime");
  const loaded = await open(join(destination, "splash"), "r");
  try {
    await prepareDevelopmentRuntimeOutput(target.desktopRoot);
    expect(await readFile(join(destination, "splash"), "utf8")).toBe("new runtime");
    expect(await loaded.readFile("utf8")).toBe("loaded runtime");
  } finally {
    await loaded.close();
  }
});

describe("package output safety", () => {
  it("restores the prior package after a failed replacement", async () => {
    const release = await macTarget("release");
    await mkdir(release.packageRoot, { recursive: true });
    await writeFile(join(release.packageRoot, "release"), "previous");
    expect(await preparePackageBuild(release)).toBe(true);
    expect(await preparePackageBuild(release)).toBe(true);
    await mkdir(release.packageRoot);
    await writeFile(join(release.packageRoot, "release"), "partial");

    await rollbackPackageBuild(release, true);

    expect(await readFile(join(release.packageRoot, "release"), "utf8")).toBe("previous");
  });

  it("selects only supported package outputs", async () => {
    const root = await mkdtemp(join(tmpdir(), "garden-desk-package-target-"));
    roots.push(root);
    const desktop = join(root, "packages", "desktop");
    expect(
      packageBuildTarget(desktop, "darwin", "arm64", ["build", "--no-bundle"]),
    ).toBeUndefined();
    expect(packageBuildTarget(desktop, "win32", "x64", ["build", "--debug"])).toBeUndefined();
    expect(packageBuildTarget(desktop, "win32", "x64", ["build"])?.packageRoot).toBe(
      join(desktop, "src-tauri/target/release/bundle/windows/Garden Desk"),
    );
  });
});
