export interface ResourceHashes {
  migrations: Record<string, string>;
  windowsPipeGuard?: string;
  windowsSetupHelper?: string;
  windowsSetupHelperSignature?: string;
  inferenceHelper?: string;
  inferenceHelperSignature?: string;
  agentHelper?: string;
  agentHelperSignature?: string;
  agentKernel?: string;
  agentInitramfs?: string;
  resourceManifest?: string;
}
