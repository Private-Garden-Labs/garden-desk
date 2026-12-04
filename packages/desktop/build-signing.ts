import { spawnSync } from "node:child_process";

function run(command: string, args: string[], env?: NodeJS.ProcessEnv): void {
  const result = spawnSync(command, args, { encoding: "utf8", env, stdio: "pipe" });
  if (result.status === 0) return;
  const detail = result.error?.message ?? result.stderr ?? result.stdout ?? "unknown failure";
  throw new Error(`${command} failed: ${detail}`);
}

export function signExecutable(executable: string, entitlements?: string): string {
  const identity = process.env.APPLE_SIGNING_IDENTITY;
  const args = ["--force", "--sign", identity ?? "-"];
  if (identity !== undefined) args.push("--options", "runtime", "--timestamp");
  if (entitlements !== undefined) args.push("--entitlements", entitlements);
  run("codesign", [...args, executable]);
  run("codesign", ["--verify", "--strict", executable]);
  return identity === undefined ? "macos-adhoc" : `macos-identity-${identity}`;
}
