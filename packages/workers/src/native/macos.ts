import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  NativeWorkerHandle,
  NativeWorkerLauncher,
  NativeWorkerLaunchRequest,
} from "./launcher.js";
import { NativeWorkerLaunchError } from "./launcher.js";

function literal(path: string): string {
  return JSON.stringify(resolve(path));
}

function credentialPaths(): string[] {
  return [
    ".aws",
    ".azure",
    ".config/gcloud",
    ".config/gh",
    ".docker",
    ".kube",
    ".netrc",
    ".npmrc",
    ".ssh",
    "Library/Keychains",
  ].map((path) => join(homedir(), path));
}

function runtimeReadPaths(workerEntryPath: string): string[] {
  const workerDirectory = dirname(workerEntryPath);
  const packagedModules = join(workerDirectory, "node_modules");
  if (existsSync(packagedModules)) return [workerDirectory, packagedModules];
  return [
    resolve(workerDirectory, "../.."),
    resolve(workerDirectory, "../../..", "shared"),
    resolve(workerDirectory, "../../../..", "node_modules"),
  ];
}

const SYSTEM_READ_PATHS = ["/System", "/usr/lib"];

function parentPaths(path: string): string[] {
  const parents: string[] = [];
  let current = resolve(path);
  while (current !== dirname(current)) {
    current = dirname(current);
    parents.push(current);
  }
  return parents;
}

function hostDataDeny(
  readPaths: string[],
  temporaryRoot: string,
  runtimeExecutable: string,
  modelPaths: string[] = [],
): string {
  const exceptions = [
    '(literal "/")',
    ...parentPaths(temporaryRoot).map((path) => `(literal ${literal(path)})`),
    ...SYSTEM_READ_PATHS.map((path) => `(subpath ${literal(path)})`),
    ...readPaths.map((path) => `(subpath ${literal(path)})`),
    `(literal ${literal(runtimeExecutable)})`,
    `(literal ${literal(temporaryRoot)})`,
    `(subpath ${literal(temporaryRoot)})`,
    ...modelPaths.map((path) => `(literal ${literal(path)})`),
  ];
  const outsideExceptions = exceptions.map((rule) => `(require-not ${rule})`).join(" ");
  return `(deny file-read-data (require-all (subpath "/") ${outsideExceptions}))`;
}

function sandboxProfile(
  request: NativeWorkerLaunchRequest,
  temporaryRoot: string,
  deniedPaths: string[],
  { runtimeExecutable, runtimeRoot }: { runtimeExecutable: string; runtimeRoot: string },
): string {
  const protectedRules = [...deniedPaths, ...credentialPaths()]
    .map((path) => `(subpath ${literal(path)})`)
    .join(" ");
  const server = request.serverArguments !== undefined;
  const readPaths =
    request.modelPath !== undefined ? [runtimeRoot] : runtimeReadPaths(request.workerEntryPath);
  const modelPaths =
    request.readPaths ?? (request.modelPath === undefined ? [] : [request.modelPath]);
  const readable = [...new Set([...modelPaths, ...modelPaths.map(dirname)])];
  const socket = literal(join(temporaryRoot, "s.sock"));
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    ...(server
      ? [
          `(allow network-bind (local unix-socket (literal ${socket})))`,
          `(allow network-inbound (local unix-socket (literal ${socket})))`,
        ]
      : []),
    '(deny mach-lookup (global-name "com.apple.securityd"))',
    hostDataDeny(readPaths, temporaryRoot, runtimeExecutable, readable),
    `(deny file-write* (require-not (subpath ${literal(temporaryRoot)})))`,
    "(deny process-fork)",
    "(deny process-exec)",
    `(allow process-exec (require-all (process-path "/usr/bin/sandbox-exec") (literal ${literal(runtimeExecutable)})))`,
    ...(server
      ? [
          `(allow process-fork (process-path ${literal(runtimeExecutable)}))`,
          `(allow process-exec (require-all (process-path ${literal(runtimeExecutable)}) (literal ${literal(join(runtimeRoot, "engine/splash"))})))`,
        ]
      : []),
    `(allow file-read* (literal ${literal(runtimeExecutable)}))`,
    ...SYSTEM_READ_PATHS.map((path) => `(allow file-read* (subpath ${literal(path)}))`),
    ...readPaths.map((path) => `(allow file-read* (subpath ${literal(path)}))`),
    ...readable.map((path) => `(allow file-read* (literal ${literal(path)}))`),
    `(allow file-read* (subpath ${literal(temporaryRoot)}))`,
    `(allow file-write* (subpath ${literal(temporaryRoot)}))`,
    ...(protectedRules === "" ? [] : [`(deny file-read* ${protectedRules})`]),
  ].join("\n");
}

function killGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

export class MacOsNativeWorkerLauncher implements NativeWorkerLauncher {
  readonly gpu = { backend: "metal", memoryKind: "unified" } as const;
  constructor(
    private readonly deniedPaths: string[] = [],
    private readonly runtimeRoot = resolve("packages/eval/.generated/inference/macos-arm64"),
  ) {}

  // biome-ignore lint/complexity/noExcessiveLinesPerFunction: sandbox construction and process cleanup remain paired.
  async launch(request: NativeWorkerLaunchRequest): Promise<NativeWorkerHandle> {
    if (process.platform !== "darwin" || process.arch !== "arm64") {
      throw new NativeWorkerLaunchError("unsupported", "unsupported_native_worker_platform");
    }
    const server = request.serverArguments !== undefined;
    const runtime =
      request.modelPath === undefined
        ? process.execPath
        : await realpath(join(this.runtimeRoot, "python/bin/python3"));
    const temporaryRoot = await realpath(await mkdtemp(join(tmpdir(), "gd-")));
    const profile = sandboxProfile(request, temporaryRoot, this.deniedPaths, {
      runtimeExecutable: runtime,
      runtimeRoot: this.runtimeRoot,
    });
    const socket = join(temporaryRoot, "s.sock");
    const program =
      request.modelPath === undefined
        ? [
            "--conditions=gardendesk-runtime",
            request.workerEntryPath,
            "--memory-budget",
            String(request.memoryBudgetBytes),
          ]
        : server
          ? [
              "-I",
              "-B",
              "-u",
              join(this.runtimeRoot, "splash-server.py"),
              request.modelPath,
              "--host",
              `unix:${socket}`,
              ...(request.serverArguments ?? []),
            ]
          : [
              "-I",
              "-B",
              "-u",
              join(this.runtimeRoot, "encoder.py"),
              request.modelPath,
              String(request.memoryBudgetBytes),
            ];
    const args = ["-p", profile, runtime, ...program];
    const child = spawn("/usr/bin/sandbox-exec", args, {
      cwd: temporaryRoot,
      detached: server,
      env: {
        HOME: temporaryRoot,
        ...(request.modelPath === undefined
          ? {}
          : {
              SPLASH_DATA_DIR: temporaryRoot,
              SPLASH_APP_PID: String(process.pid),
              HF_HUB_OFFLINE: "1",
              TOKENIZERS_PARALLELISM: "false",
              HF_HUB_DISABLE_TELEMETRY: "1",
            }),
        TMPDIR: temporaryRoot,
        PATH: "/usr/bin:/bin",
        NODE_NO_WARNINGS: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exited = new Promise<void>((accept) => {
      child.once("close", () => accept());
      child.once("error", () => accept());
    });
    let disposed = false;
    return {
      process: child,
      ...(request.serverArguments === undefined
        ? {}
        : { connect: () => createConnection(join(temporaryRoot, "s.sock")) }),
      async dispose() {
        if (disposed) return;
        disposed = true;
        if (server && child.pid !== undefined) killGroup(child.pid);
        else child.kill("SIGKILL");
        await exited;
        await rm(temporaryRoot, { recursive: true, force: true });
      },
    };
  }
}
