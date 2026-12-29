import { spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { join } from "node:path";
import { PROTOCOL_VERSION, type RpcResponse, RpcResponseSchema } from "@gardendesk/shared";

interface WindowsPipeSecurityReport {
  currentUserOnly: boolean;
  currentUserSid: string;
  restrictedConnectionDenied: boolean;
  sddl: string;
}

interface RpcMethodInput {
  method: string;
  params: Record<string, unknown>;
  protocolVersion?: number;
  timeoutMs?: number;
}

export function rpcMethod(endpoint: string, input: RpcMethodInput): Promise<RpcResponse> {
  return new Promise((accept, reject) => {
    const socket = createConnection(endpoint);
    let output = "";
    socket.setEncoding("utf8");
    socket.setTimeout(input.timeoutMs ?? 5000, () => socket.destroy(new Error("RPC timed out.")));
    socket.on("data", (chunk) => (output += chunk));
    socket.once("error", reject);
    socket.once("connect", () => {
      socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: "gate", method: input.method, params: input.params, protocolVersion: input.protocolVersion ?? PROTOCOL_VERSION })}\n`,
      );
    });
    socket.once("end", () => {
      try {
        accept(RpcResponseSchema.parse(JSON.parse(output)));
      } catch (error) {
        reject(error);
      }
    });
  });
}

export function rpc(
  endpoint: string,
  protocolVersion: number = PROTOCOL_VERSION,
  timeoutMs = 5000,
): Promise<RpcResponse> {
  return rpcMethod(endpoint, {
    method: "status",
    params: {},
    protocolVersion,
    timeoutMs,
  });
}

export function rpcResult(response: RpcResponse): unknown {
  if ("result" in response) return response.result;
  throw new Error("RPC method failed.");
}

export function windowsPipeSecurity(endpoint: string): WindowsPipeSecurityReport {
  const helper = join(
    process.cwd(),
    "packages/core/native/windows-pipe-guard/.generated/garden-desk-pipe-guard.exe",
  );
  const result = spawnSync(helper, ["probe", endpoint], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || "Windows pipe security probe failed.");
  return JSON.parse(result.stdout) as WindowsPipeSecurityReport;
}

export async function waitForRpc(endpoint: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      await rpc(endpoint, PROTOCOL_VERSION, 100);
      return;
    } catch {
      await new Promise((accept) => setTimeout(accept, 25));
    }
  }
  throw new Error("Daemon did not become responsive.");
}
