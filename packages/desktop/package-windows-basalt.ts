import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import manifest from "../../assets/windows-basalt-runtime.json" with { type: "json" };
import { hashFile } from "./package-compliance.js";

function extractSources(archive: string, destination: string, paths: string[]) {
  const prefix = `basalt-${manifest.revision}/`;
  execFileSync("tar", [
    "-xf",
    archive,
    "-C",
    destination,
    "--strip-components",
    "1",
    "--exclude",
    "*/serve/tests",
    "--exclude",
    "*/serve/web",
    ...paths.map((path) => prefix + path),
  ]);
}

async function stageNative(
  sourceArchive: string,
  cached: string,
  destination: string,
  buildRoot: string,
) {
  const executable = "basalt.exe";
  const cachedBinary = join(cached, executable);
  const useCached =
    existsSync(cachedBinary) && (await hashFile(cachedBinary)) === manifest.binaries[executable];
  let binary = cachedBinary;
  let libraries = cached;
  if (!useCached) {
    const toolkit = process.env.CUDA_PATH;
    if (!toolkit)
      throw new Error(
        "Building Basalt requires the CUDA 13.0 Update 2 Toolkit and an x64 Visual Studio developer shell.",
      );
    await mkdir(buildRoot, { recursive: true });
    extractSources(sourceArchive, buildRoot, []);
    const build = join(buildRoot, "build");
    execFileSync(
      "cmake",
      [
        "-S",
        buildRoot,
        "-B",
        build,
        "-G",
        "Ninja",
        "-DCMAKE_BUILD_TYPE=Release",
        "-DBASALT_MODELS=qwen4exp",
        "-DCMAKE_CUDA_ARCHITECTURES=120",
      ],
      { stdio: "inherit" },
    );
    execFileSync("cmake", ["--build", build, "--target", "basalt"], { stdio: "inherit" });
    binary = join(buildRoot, "bin", executable);
    libraries = join(toolkit, "bin", "x64");
  }
  await copyFile(binary, join(destination, executable));
  for (const [name, expected] of Object.entries(manifest.binaries)) {
    if (name === executable) continue;
    const file = join(destination, name);
    await copyFile(join(libraries, name), file);
    if ((await hashFile(file)) !== expected)
      throw new Error(`Basalt library checksum mismatch: ${name}`);
  }
}

export async function stageWindowsBasalt(destination: string, archives: string) {
  const repository = resolve(import.meta.dirname, "../..");
  const source = join(archives, manifest.source.archive);
  if ((await hashFile(source)) !== manifest.source.sha256)
    throw new Error("Basalt source checksum mismatch.");
  const bin = join(destination, "bin");
  await mkdir(bin, { recursive: true });
  await stageNative(
    source,
    resolve(repository, "../run-llm/bin"),
    bin,
    resolve(archives, "..", `build-${manifest.revision}`),
  );
  extractSources(source, destination, [
    "serve",
    "tools/model_file.py",
    "tools/tokenizer.py",
    "data/profiles/qwen4exp-40x256.prof",
    "LICENSE",
    "THIRD_PARTY_LICENSES",
  ]);
  for (const name of ["cuda-runtime-LICENSE.txt", "flatbuffers-LICENSE.txt"]) {
    await copyFile(join(repository, "assets/licenses", name), join(destination, name));
  }
  for (const asset of manifest.archives) {
    const archive = join(archives, asset.archive);
    if ((await hashFile(archive)) !== asset.sha256)
      throw new Error(`Invalid or missing ${asset.archive}. Run pnpm inference:fetch.`);
    const target =
      asset.package === "CPython" ? destination : join(destination, "python/Lib/site-packages");
    await mkdir(target, { recursive: true });
    execFileSync("tar", ["-xf", archive, "-C", target]);
  }
  for (const name of ["basalt-server.py", "encoder.py"]) {
    await copyFile(
      join(repository, "packages/workers/src/inference", name),
      join(destination, name),
    );
  }
  await stageProbe(repository, join(destination, "probe"));
}

async function stageProbe(repository: string, probe: string) {
  await mkdir(probe, { recursive: true });
  await copyFile(process.execPath, join(probe, "node.exe"));
  await build({
    entryPoints: [join(repository, "packages/workers/src/inference/worker.ts")],
    bundle: true,
    outfile: join(probe, "worker.mjs"),
    platform: "node",
    format: "esm",
    target: "node24",
  });
}
