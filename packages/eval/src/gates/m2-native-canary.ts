if (process.platform !== "darwin") throw new Error("Apple silicon is required.");
await import("./m2-macos-canary.js");
