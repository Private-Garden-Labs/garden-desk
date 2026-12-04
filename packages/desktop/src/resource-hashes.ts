export interface ResourceHashes {
  migrations: Record<string, string>;
  agentHelper?: string;
  agentHelperSignature?: string;
  agentKernel?: string;
  agentInitramfs?: string;
  resourceManifest?: string;
}
