# Garden Desk

**Private work should stay private.**

Garden Desk is a free desktop agent for work with local files. Choose a folder or attach files, describe the result you need, and review what it makes. It runs on your computer with no account, telemetry, or cloud service.

About the name: the cloud is a noisy city with no privacy. Garden Desk is your own desk in a private backyard, where nobody tracks you.

<img width="1467" height="967" alt="Screenshot 2026-09-28 at 13 13 41" src="https://github.com/user-attachments/assets/2817bdfc-3567-41da-b8dc-3848c9b5d78c" />


## How it works

```text
Desktop (Tauri and React)
  └─ Garden Desk Core (TypeScript and Node.js)
       ├─ Supervised local model (Qwen4-35B-A3B)
       └─ No-network microVM (virtual machine with no network device)
            /source: selected folder, read-only
            /workspace: private working files
```

Core controls folder access, approvals, audit, and recovery. The model proposes work; Core runs file tools and code in the microVM. The selected folder stays read-only. You choose where to save results.

## Get Garden Desk

On a Mac, local inference requires an M3 or later chip, macOS 26.4 or later, and at least 24 GB of unified memory. Allow about 38 GB for the first model download. Below 48 GB, Splash automatically streams experts to stay within its memory budget. We verified chat on a 48 GB Mac. The 24 GB configuration still awaits hardware verification.

On Windows 11 x64, use Pro or Enterprise with Hyper-V and an NVIDIA Blackwell GPU with compute capability 12.0. The first download includes a 45.4 GB model pack. We verified chat on an RTX 5070 Ti with 16 GB of VRAM and 32 GB of system RAM. Later starts reuse the model on both platforms.

See the [release page](https://gardendesk.ai/releases/) or [build from source](docs/DEVELOPMENT_WORKFLOW.md#local-source-setup).

## Learn more

Read the [architecture and security model](docs/ARCHITECTURE.md), [product principles](docs/PRODUCT.md), and [license](LICENSE). See the [website and demo](https://gardendesk.ai/).

## Supporters

Every feature stays free for everyone. US federal and EU law data packs are free; other country data packs and their verified updates are paid.

**Company sponsors:** none yet.

**Sponsors:** none yet.

See the [supporters page](https://gardendesk.ai/supporters/) or [support the work](https://github.com/sponsors/Private-Garden-Labs).
