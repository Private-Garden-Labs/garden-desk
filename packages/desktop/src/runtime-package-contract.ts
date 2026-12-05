export function nativeRuntimePackages(
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
): string[] {
  if (platform === "win32" && architecture === "x64") return ["windows-basalt-x64"];
  if (platform === "darwin" && architecture === "arm64") {
    return ["macos-arm64"];
  }
  throw new Error("Unsupported Garden Desk inference runtime target.");
}
