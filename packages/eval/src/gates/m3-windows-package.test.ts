import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("M3 Windows package contract", () => {
  it("passes every packaged Windows runtime and guest resource to Core", async () => {
    const source = (
      await Promise.all(
        ["main.rs", "core_arguments.rs"].map((name) =>
          readFile(join(process.cwd(), "packages/desktop/src-tauri/src", name), "utf8"),
        ),
      )
    ).join("\n");
    for (const value of [
      "inference/windows-cuda-x64/llama-server.exe",
      "inference/garden-desk-appcontainer-launcher.exe",
      "workers/garden-desk-hcs-helper.exe",
      "workers/images",
      "--packaged-model-store",
    ]) {
      expect(source).toContain(value);
    }
  });
});

describe("M3 Windows portable package", () => {
  it("produces one portable application with every backend and no online installer", async () => {
    const [configuration, staging, assets] = await Promise.all([
      readFile(join(process.cwd(), "packages/desktop/src-tauri/tauri.windows.conf.json"), "utf8"),
      readFile(join(process.cwd(), "packages/desktop/stage-windows-application.ts"), "utf8"),
      readFile(join(process.cwd(), "assets/inference-runtime.json"), "utf8"),
    ]);
    expect(JSON.parse(configuration)).toEqual({ bundle: { active: false } });
    for (const value of [
      "windows-portable-directory",
      "Garden Desk.exe",
      "garden-desk-core.exe",
      "resource-manifest.json",
      "nativeRuntimePackages()",
      "canonicalGenerationModelPath",
    ]) {
      expect(staging).toContain(value);
    }
    const cuda = JSON.parse(assets).platforms["windows-cuda-x64"];
    expect(cuda.archive).toBe("llama-prism-b12232-f702476-bin-win-cuda-13.3-x64.zip");
    expect(Object.values(cuda.dependencies[0].files)).toEqual([
      "cublas64_13.dll",
      "cublasLt64_13.dll",
      "cudart64_13.dll",
    ]);
  });
});

describe("M3 Windows image runtime", () => {
  it("packages the exact application-local Visual C++ dependencies", async () => {
    const source = await readFile(join(process.cwd(), "assets/inference-runtime.json"), "utf8");
    const runtime = (
      JSON.parse(source) as {
        platforms: { "windows-hip-x64": { dependencies: Array<{ files: object }> } };
      }
    ).platforms["windows-hip-x64"];
    expect(Object.keys(runtime.dependencies[0]?.files ?? {})).toEqual([
      "msvcp140.dll",
      "vcruntime140.dll",
      "vcruntime140_1.dll",
    ]);
  });

  it("packages the OpenMP runtime that the CUDA CPU backends import", async () => {
    const source = await readFile(join(process.cwd(), "assets/inference-runtime.json"), "utf8");
    const runtime = (
      JSON.parse(source) as {
        platforms: { "windows-cuda-x64": { dependencies: Array<{ files: object }> } };
      }
    ).platforms["windows-cuda-x64"];
    expect(Object.keys(runtime.dependencies[1]?.files ?? {})).toContain("vcomp140.dll");
  });
});

describe("M3 model package input", () => {
  it("maps the canonical model pair only for model-bearing desktop commands", async () => {
    const [baseSource, packageSource, launcher] = await Promise.all([
      readFile(join(process.cwd(), "packages/desktop/src-tauri/tauri.conf.json"), "utf8"),
      readFile(
        join(process.cwd(), "packages/desktop/src-tauri/tauri.package-model.conf.json"),
        "utf8",
      ),
      readFile(join(process.cwd(), "packages/desktop/run-tauri.ts"), "utf8"),
    ]);
    const base = JSON.parse(baseSource) as { bundle: { resources: Record<string, string> } };
    const packageConfiguration = JSON.parse(packageSource) as {
      bundle: { resources: Record<string, string> };
    };
    expect(base.bundle.resources).not.toHaveProperty(
      "../../eval/.generated/models/ternary-bonsai-2.5-27b-pq2_0.gguf",
    );
    expect(packageConfiguration.bundle.resources).toEqual({
      "resources/core/": "resources/core/",
      "../../eval/.generated/models/ternary-bonsai-2.5-27b-pq2_0.gguf":
        "resources/core/models/ternary-bonsai-2.5-27b-pq2_0.gguf",
      "../../eval/.generated/models/ternary-bonsai-2.5-27b-mmproj-q8_0.gguf":
        "resources/core/models/ternary-bonsai-2.5-27b-mmproj-q8_0.gguf",
      "../../eval/.generated/models/qwen3-embedding-0.6b-q8_0.gguf":
        "resources/core/models/qwen3-embedding-0.6b-q8_0.gguf",
      "../../../assets/fonts/LICENSE.txt": "assets/fonts/LICENSE.txt",
    });
    expect(launcher).toContain('tauriArguments[0] === "dev"');
    expect(launcher).toContain('tauriArguments[0] === "build"');
    expect(launcher).toContain('"tauri.package-model.conf.json"');
  });
});

describe("M3 Windows application authority", () => {
  it("keeps the application non-elevated and enforces setup natively", async () => {
    const [manifest, build, launcher, commands] = await Promise.all([
      readFile(join(process.cwd(), "packages/desktop/src-tauri/windows-app-manifest.xml"), "utf8"),
      readFile(join(process.cwd(), "packages/desktop/src-tauri/build.rs"), "utf8"),
      readFile(join(process.cwd(), "packages/desktop/run-tauri.ts"), "utf8"),
      readFile(join(process.cwd(), "packages/desktop/src-tauri/src/commands.rs"), "utf8"),
    ]);
    expect(manifest).toContain('level="asInvoker"');
    expect(manifest).not.toContain('level="requireAdministrator"');
    expect(launcher).not.toContain("--garden-desk-windows-elevated-dev");
    expect(launcher).not.toContain("-Verb RunAs");
    expect(launcher).toContain('process.platform === "win32"');
    expect(launcher).toContain('tauriArguments[0] === "dev"');
    expect(launcher).toContain('tauriArguments.push("--no-watch")');
    expect(commands).toContain("crate::windows_setup::require_ready()?");
    expect(build).toContain(
      ["fn main() {", "    anchor_windows_package();", "    build_desktop();", "}"].join("\n"),
    );
  });
});

describe("M3 Windows setup helper", () => {
  it("builds and signs only the fixed Windows permission helper", async () => {
    const [signing, setup, setupArguments, resources, setupResource] = await Promise.all([
      readFile(join(process.cwd(), "packages/desktop/build-signing.ts"), "utf8"),
      readFile(
        join(process.cwd(), "packages/desktop/native/windows-hyper-v-setup/src/main.rs"),
        "utf8",
      ),
      readFile(
        join(
          process.cwd(),
          "packages/desktop/native/windows-hyper-v-setup/src/windows/arguments.rs",
        ),
        "utf8",
      ),
      readFile(join(process.cwd(), "packages/desktop/package-resources.ts"), "utf8"),
      readFile(join(process.cwd(), "packages/desktop/windows-setup-resource.ts"), "utf8"),
    ]);
    expect(signing).toContain("windowsSigningConfiguration");
    expect(signing).toContain("/dlib");
    expect(setupArguments).toContain('arguments[0] != "--requester-pid"');
    expect(setup).toContain("S-1-5-32-578");
    expect(setup).toContain("NetLocalGroupAddMembers");
    expect(resources).toContain("installWindowsSetupHelper");
    expect(setupResource).toContain("windowsSetupHelperSignature");
    expect(setupResource).toContain("garden-desk-hyper-v-setup.exe");
  });
});

describe("M3 Windows transport helper", () => {
  it("signs the packaged current-user transport helper", async () => {
    const resources = await readFile(
      join(process.cwd(), "packages/desktop/package-resources.ts"),
      "utf8",
    );
    const installer = resources.slice(resources.indexOf("function installWindowsPipeGuard"));
    expect(installer.slice(0, installer.indexOf("\n}"))).toContain("signExecutable(pipeGuard)");
  });
});

describe("M3 Windows inference runtime", () => {
  it("compiles the workers before deploying their runtime", async () => {
    const build = await readFile(
      "packages/workers/native/windows-appcontainer-launcher/build.ts",
      "utf8",
    );
    const compile = build.indexOf('run(process.execPath, [tsc, "-b", "packages/workers"])');
    expect(compile).toBeGreaterThanOrEqual(0);
    expect(build.indexOf("deployRuntime(workspaceRoot)")).toBeGreaterThan(compile);
  });

  it("verifies the staged runtime before signing and keeps vendor signatures", async () => {
    const [source, manifest] = await Promise.all([
      readFile(join(process.cwd(), "packages/desktop/package-image-resources.ts"), "utf8"),
      readFile(join(process.cwd(), "assets/inference-runtime.json"), "utf8"),
    ]);
    expect(source).toContain("requireStagedRuntime(sha256, source, manifest, platform)");
    expect(source).toContain("!windowsSignatureValid(path)");
    const { platforms } = JSON.parse(manifest) as {
      platforms: Record<string, { stagedSha256?: string }>;
    };
    for (const runtime of Object.values(platforms)) {
      expect(runtime.stagedSha256).toMatch(/^[a-f0-9]{64}$/u);
    }
  });
});

describe("M3 inference runtime provenance", () => {
  it("names one fork release in the packaged notice", async () => {
    const [compliance, manifest] = await Promise.all([
      readFile(join(process.cwd(), "packages/desktop/package-compliance.ts"), "utf8"),
      readFile(join(process.cwd(), "assets/inference-runtime.json"), "utf8"),
    ]);
    const { revision } = JSON.parse(manifest) as { revision: string };
    expect([...new Set(compliance.match(/prism-b\d+-[0-9a-f]+/gu))]).toEqual([revision]);
  });
});
