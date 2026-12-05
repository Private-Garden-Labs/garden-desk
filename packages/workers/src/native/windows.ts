import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { NativeWorkerLaunchRequest } from "./launcher.js";
import { connectWindowsSocket, protectSocketDirectory } from "./private-socket.js";

export function windowsHelperEnvironment(): NodeJS.ProcessEnv {
  const root = process.env.WINDIR ?? "C:\\Windows";
  return { PATH: join(root, "System32"), SystemRoot: root, WINDIR: root };
}

export class WindowsNativeWorkerLauncher {
  readonly gpu;
  private prepared: Promise<void> | undefined;
  private constructor(
    dedicatedBytes: number,
    private readonly deviceUuid: string,
    private readonly helper = resolve(
      "packages/workers/native/windows-appcontainer-launcher/.generated/garden-desk-appcontainer-launcher.exe",
    ),
    private readonly runtime = resolve("packages/eval/.generated/inference/windows-basalt-x64"),
  ) {
    this.gpu = {
      backend: "cuda",
      memoryKind: "dedicated",
      detectedMemoryBytes: dedicatedBytes,
    } as const;
  }

  static async detect(helper?: string, runtime?: string) {
    if (process.platform !== "win32" || process.arch !== "x64") return undefined;
    const env = windowsHelperEnvironment();
    const result = await promisify(execFile)(
      join(env.SystemRoot as string, "System32/nvidia-smi.exe"),
      ["--query-gpu=uuid,compute_cap,memory.total", "--format=csv,noheader,nounits"],
      {
        env: { ...env, ProgramFiles: process.env.ProgramFiles },
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 4096,
      },
    ).catch(() => undefined);
    const match = /^(GPU-[a-f\d-]+),\s*12\.0,\s*(\d+)\s*$/imu.exec(result?.stdout ?? "");
    if (!match?.[1] || Number(match[2]) <= 0) return undefined;
    return new WindowsNativeWorkerLauncher(Number(match[2]) * 1024 ** 2, match[1], helper, runtime);
  }

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: both confined processes share one scratch directory and teardown.
  async launch(request: NativeWorkerLaunchRequest) {
    const server = request.serverArguments;
    const scratch = await mkdtemp(join(tmpdir(), "gd-"));
    const children: ChildProcessWithoutNullStreams[] = [];
    const exits: Promise<void>[] = [];
    const run = (exe: string, args: string[], gpu: string[]) => {
      const child = spawn(
        this.helper,
        [
          "run-server",
          "--parent-pid",
          String(process.pid),
          "--executable",
          exe,
          "--scratch",
          scratch,
          "--memory",
          String(request.memoryBudgetBytes + (gpu.length ? this.gpu.detectedMemoryBytes : 0)),
          ...gpu,
          ...(request.readPaths ?? []).flatMap((path) => ["--read", resolve(path)]),
          "--",
          ...args,
        ],
        {
          cwd: scratch,
          env: windowsHelperEnvironment(),
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      children.push(child);
      exits.push(new Promise<void>((done) => child.once("close", () => done())));
      child.stdin.on("error", () => {});
      return child;
    };
    let closing: Promise<void> | undefined;
    const dispose = () =>
      (closing ??= (async () => {
        for (const child of children) if (child.exitCode === null) child.kill();
        await Promise.all(exits);
        await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      })());
    try {
      await protectSocketDirectory(scratch);
      this.prepared ??= promisify(execFile)(this.helper, ["prepare", "--read", this.runtime], {
        env: windowsHelperEnvironment(),
        windowsHide: true,
      })
        .then(() => {})
        .catch((error: unknown) => {
          this.prepared = undefined;
          throw error;
        });
      await this.prepared;
      const python = join(this.runtime, "python", "python.exe");
      if (!request.modelPath) {
        const node = join(this.runtime, "probe", "node.exe");
        return {
          process: run(
            node,
            [
              join(dirname(node), "worker.mjs"),
              "--memory-budget",
              String(request.memoryBudgetBytes),
            ],
            [],
          ),
          dispose,
        };
      }
      if (!server)
        return {
          process: run(
            python,
            [
              "-I",
              "-B",
              "-u",
              join(this.runtime, "encoder.py"),
              request.modelPath,
              String(request.memoryBudgetBytes),
            ],
            [],
          ),
          dispose,
        };
      const socket = join(scratch, "s.sock");
      const profile = join(this.runtime, "data", "profiles", "qwen4exp-40x256.prof");
      const engine = run(
        join(this.runtime, "bin", "basalt.exe"),
        ["--serve", ...server, "--expert-profile", profile],
        ["--gpu-backend", "cuda", "--cuda-device-uuid", this.deviceUuid],
      );
      const frontend = run(
        python,
        ["-I", "-B", "-u", join(this.runtime, "basalt-server.py"), request.modelPath, socket],
        [],
      );
      engine.stdout.pipe(frontend.stdin);
      frontend.stdout.pipe(engine.stdin);
      for (const child of children) {
        child.once("error", () => {
          void dispose();
        });
        child.once("close", () => {
          void dispose();
        });
      }
      return {
        process: frontend,
        engineDiagnostics: engine.stderr,
        ready: async () =>
          access(socket).then(
            () => true,
            () => false,
          ),
        connect: () => connectWindowsSocket(this.helper, socket),
        dispose,
      };
    } catch (error) {
      await dispose();
      throw error;
    }
  }
}
