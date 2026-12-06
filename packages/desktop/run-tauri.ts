import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  completePackageBuild,
  packageBuildTarget,
  preparePackageBuild,
  rollbackPackageBuild,
} from "./package-output-cleanup.js";

const desktopRoot = fileURLToPath(new URL(".", import.meta.url));

function notarizeMacDiskImage(tauriRoot: string): void {
  const { version } = JSON.parse(readFileSync(join(tauriRoot, "tauri.conf.json"), "utf8"));
  const image = join(
    tauriRoot,
    "target",
    "release",
    "bundle",
    "dmg",
    `Garden Desk_${version}_aarch64.dmg`,
  );
  for (const args of [
    ["notarytool", "submit", image, "--keychain-profile", "garden-desk", "--wait"],
    ["stapler", "staple", image],
  ]) {
    const result = spawnSync("xcrun", args, { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`xcrun ${args[0]} failed for ${image}.`);
  }
}

function pathVariable(): string {
  return Object.keys(process.env).find((name) => name.toLowerCase() === "path") ?? "PATH";
}

function cargoDirectory(currentPath: string): string {
  const candidates = [
    ...(process.env.CARGO_HOME === undefined ? [] : [join(process.env.CARGO_HOME, "bin")]),
    join(homedir(), ".cargo", "bin"),
    ...currentPath.split(delimiter),
  ];
  const directory = candidates.find((candidate) =>
    existsSync(join(candidate, process.platform === "win32" ? "cargo.exe" : "cargo")),
  );
  if (directory === undefined) {
    throw new Error("Cargo was not found in PATH, CARGO_HOME/bin, or ~/.cargo/bin.");
  }
  return directory;
}

if (
  !(process.platform === "darwin" && process.arch === "arm64") &&
  !(process.platform === "win32" && process.arch === "x64")
) {
  throw new Error("Unsupported Garden Desk desktop build host.");
}
const pathName = pathVariable();
const currentPath = process.env[pathName] ?? "";
const rustBin = cargoDirectory(currentPath);
const environment = {
  ...process.env,
  [pathName]: [rustBin, currentPath].filter(Boolean).join(delimiter),
};
const tauriCli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const tauriArguments = process.argv.slice(2);
if (tauriArguments[0] === "dev") {
  const preparation = spawnSync(
    process.execPath,
    ["--import", "tsx", join(desktopRoot, "prepare-dev.ts")],
    {
      cwd: desktopRoot,
      env: environment,
      stdio: "inherit",
    },
  );
  if (preparation.error !== undefined) throw preparation.error;
  if (preparation.status !== 0) throw new Error("Desktop preparation failed.");
}
if (tauriArguments[0] === "build" && process.env.APPLE_SIGNING_IDENTITY !== undefined) {
  tauriArguments.push(
    "--config",
    JSON.stringify({ bundle: { macOS: { signingIdentity: process.env.APPLE_SIGNING_IDENTITY } } }),
  );
}
const packageTarget = packageBuildTarget(
  desktopRoot,
  process.platform,
  process.arch,
  tauriArguments,
);
const packageBackupCreated =
  packageTarget === undefined ? false : await preparePackageBuild(packageTarget);
const result = spawnSync(process.execPath, [tauriCli, ...tauriArguments], {
  env: environment,
  stdio: "inherit",
});
if (result.error !== undefined) {
  if (packageTarget !== undefined) {
    await rollbackPackageBuild(packageTarget, packageBackupCreated);
  }
  throw result.error;
}
if (result.status !== 0) {
  if (packageTarget !== undefined) {
    await rollbackPackageBuild(packageTarget, packageBackupCreated);
  }
  process.exitCode = result.status ?? 1;
} else if (packageTarget !== undefined) {
  if (process.platform === "win32") {
    try {
      const { stageWindowsApplication } = await import("./stage-windows-application.js");
      await stageWindowsApplication(packageTarget);
    } catch (error) {
      await rollbackPackageBuild(packageTarget, packageBackupCreated);
      throw error;
    }
  }
  await completePackageBuild(packageTarget);
  if (
    process.platform === "darwin" &&
    packageTarget.profile === "release" &&
    process.env.APPLE_SIGNING_IDENTITY !== undefined
  ) {
    notarizeMacDiskImage(packageTarget.tauriRoot);
  }
}
