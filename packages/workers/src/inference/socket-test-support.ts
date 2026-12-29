import { tmpdir } from "node:os";
import { join } from "node:path";

export function testSocket(name: string): string {
  const id = `garden-desk-${name}-${process.pid}`;
  return process.platform === "win32" ? `\\\\.\\pipe\\${id}` : join(tmpdir(), `${id}.sock`);
}
