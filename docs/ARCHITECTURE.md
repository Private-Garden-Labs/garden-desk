# Architecture

This model release supports Apple silicon macOS and Windows x64 with NVIDIA Blackwell. It is a local desktop agent: a person picks a folder or attaches files, asks for a result, and gets files back. Earlier plans, decision records, research, and milestone evidence are in Git history (`git show aec683a9:docs/`).

## Layers

```text
Desktop (Tauri v2, React)
  └─ Garden Desk Core (Node.js, TypeScript)
       ├─ Inference worker (private model server, OS sandbox)
       └─ Session microVM (no network device)
            /source            selected folder, live and read-only
            /run/attachments   attached files, immutable
            /workspace         128 MiB, persistent, writable
```

- **Desktop.** The Rust host owns only the window, native dialogs, supervision of the exact packaged Core sidecar, and the connection to it. The webview has no shell, process, environment, network, or filesystem access. It handles opaque IDs, never host paths.
- **Core.** Core is the only product authority. It owns folder grants, attachments, sessions, the agent loop, policy, audit, inference, worker supervision, and recovery. The desktop reaches it only over a current-user named pipe on Windows and a private Unix socket on macOS. There is no TCP. Core and the desktop never run as administrator.
- **Inference worker.** On macOS, Core starts Splash on a private Unix socket. The confined Python server can start the packaged native engine. On Windows, Core runs the Basalt engine and its Python server in separate single-process, no-capability AppContainer jobs and connects them with private pipes. The CPU encoder uses a separate confined process and private pipes. Neither worker can open network connections or read credentials or workspace files.
- **MicroVM.** Each conversation gets a VM with an immutable root image. The VM has Python, Node.js, `/bin/sh`, BusyBox, and a fixed set of offline libraries, and it cannot install packages. `/workspace` is saved as a content-addressed manifest and restored after eviction or restart. Idle VMs stay in a pool sized from installed RAM.

## Agent

- The desktop displays LaTeX equations in assistant replies with native MathML. Use `\(...\)` for inline math and `$$...$$` or `\[...\]` for display math. Single dollar signs remain available for prices.
- Prompts live in `prompts/`: agents, commands, skills, and system text. They are packaged, hashed, and verified with the app.
- The main agent has up to 40 turns. Its tools are `bash`, `python`, `node`, `read`, `glob`, `grep`, `list`, `write`, `edit`, `image`, `skill`, `task`, `question`, and `review`. `read` returns numbered text for DOC, DOCX, and PDF through one fixed guest extraction.
- `task` runs one specialist child at a time in the same VM. The specialists are general, explore, matter chronology, contract obligations, document comparison, and financial review.
- `/review` reviews one attached document in a single model call with no tools. With a jurisdiction picked, a short model call first writes law search phrases. The model returns its findings as structured data; Core checks each law reference against the installed pack, marks one it cannot find "(unverified)", and writes the findings table to the chat and to a `Review - <document>.md` file delivered like other generated files; the reply appears when the review is complete, it is not streamed. `/obligations`, `/reconcile`, and `/expenses` run a specialist directly.
- To suggest commands in an empty chat, Core lists the names of up to 10 files in the selected folder; hidden files and links are skipped.
- Packaged skills are prompt-only. A person can also add, edit, or turn off skill files in the workspace `skills/` folder.
- Law texts come as data packs that the user downloads from the Data packs page. Core fetches a catalog signed with an Ed25519 key built into the app from `packs.gardendesk.ai`, checks each archive's SHA-256 against it, and unpacks the ready-built SQLite file with text and vectors into `data-packs/` in the app workspace. US federal and EU packs are free; other packs need a key. The Data packs page turns each jurisdiction, and each act inside it, on or off; the chat picks one jurisdiction at a time and searches only its turned-on acts. Each act opens as readable text in a resizable side panel, from the Data packs page or from a law reference in an answer, scrolled to the cited article, linked to its official source, and searchable like a web page. With a jurisdiction picked, the main agent gets a `laws` tool and `/review` gets matching law sections. The `laws` tool combines keyword (SQLite FTS5) and meaning (encoder vectors) results. For Romanian, the keyword index drops common word endings so plural and article forms match. Searches ask the encoder for statutory rights, duties, and prohibitions. `/review` searches each phrase the same way as the `laws` tool, then uses meaning search for each passage, and includes up to 48,000 characters of law text, at most half of it from the phrases. Long excerpts retain opening context beside the matched text within the same size limit. Answers never call a document legal and always say they are not legal advice.
- A company pack holds an organization's own documents, such as policies, templates, and precedents, and works in chat and `/review` like a law pack, except that its answers carry no legal disclaimer and its `laws` tool describes the pack by name as the user's own company documents. Core builds it from a chosen folder: it reads TXT and Markdown files itself, extracts DOC, DOCX, and PDF text in the no-network microVM, splits the text into sections of about 2,000 characters cited as `<document> §<n>`, embeds them with the app encoder, and signs the result with a publisher Ed25519 key that it creates once and keeps in the workspace. The `.gdpack` file is a zip with `pack.sqlite`, `manifest.json`, and `manifest.sig`. On import Core reads only the manifest and signature first, checks the signature, and asks about trust before it unpacks the size-capped SQLite file and checks its SHA-256; a publisher not in `data-packs/publishers.json` needs the user's one-time approval of its fingerprint, which is audited as `publisher.trusted`. Core installs company packs under `data-packs/company/<id>` and can list `.gdpack` files in a company pack folder the user picks, such as a shared drive; this adds no network destination.
- Every file created or changed under `/workspace` during a run is delivered to the user. Open uses a verified temporary copy. Save As uses a native dialog and an atomic Core write, and the webview never sees the destination path.
- At least three conversations can run at once. They share the resident model and queue guest work within the computer's CPU and memory limits.
- Core compacts the conversation at 80 percent of the context. A session summary keeps continuity across runs. After a crash, runs left running are marked failed. Model reasoning is never stored.

## Security Boundary

- The model proposes tool calls. Core validates each call and runs it in the guest. The model never gets host authority.
- Network isolation comes from the VM having no network device, not from matching commands or URLs. Do not add filters inside the VM.
- Selected folders are never writable. Only an explicit Open or Save As crosses back to the host.
- Guest output that enters host state is checked for schema, path, size, and hash.
- Core downloads missing model files from catalog-pinned Hugging Face revisions. It checks the size and SHA-256 before it installs each file. Data pack requests go to `packs.gardendesk.ai`. A saved pack key goes only to that service.
- There is no telemetry, analytics, or crash reporting. Audit records are local and hash-chained, and leave the machine only by explicit export. Besides session, folder, file, and model events, they record each tool call (name and argument hash), each answer to an agent question, each law search (jurisdiction and citations found), and each generated file, tagged with the session. A new record is checked only against the stored chain head; a full check walks the whole chain.
- Export work record, in the session's technical details, writes a Markdown file and a matching JSON file to a folder the user picks. They list what the user asked, each step, command, and answer, the files read and written, the law consulted, and whether the audit chain verified, with its head and the session's audit rows. They never include model prompts. Each export is itself audited.
- Data at rest relies on the operating-system account and disk encryption.

## Model And Hardware

- On macOS, use an M3 or later chip, macOS 26.4 or later, and at least 24 GB of unified memory. Splash 1.7.8 serves Qwen4-35B-A3B (UD-Q4_K_M) with its BF16 image projector and the RadixArk DFlash2 draft.
- Core installs each model on first use and reuses the verified files. The macOS generator and its companion files need about 36.9 GB on disk. Law search and company packs use the separate Qwen3-Embedding-0.6B CPU encoder with ONNX Runtime. Its files need about 625 MB.
- On a Mac below 48 GB, Splash sizes its expert cache automatically (`--expert-memory auto`). From 48 GB up, it keeps all experts in RAM by default (`--expert-memory off`). The n-gram table defaults to SSD with a 256 MiB RAM cache. Technical Details saves overrides for both switches. Select **Restart to apply** to change a running model. Chat was verified on a 48 GB Mac. The 24 GB admission threshold still awaits a live hardware check.
- Chat and image inspection share one model process.
- On Windows, the managed 45.4 GB NVFP4 pack contains the generator, tokenizer and image encoder. Below 48 GiB of system RAM, Basalt reads experts outside the GPU cache from the model file as needed. From 48 GiB up, it keeps them in RAM by default. The n-gram table defaults to SSD. Saved settings take precedence. Basalt reserves one full context on the GPU and can keep two inactive chats' attention caches in RAM while leaving 4 GiB free. Under memory pressure Core admits one task at a time. A task waiting for a user answer gives up its place until answered. Keep the managed model cache on an SSD for SSD reads.
- Core and the evaluation harness select the same runtime adapter. Each adapter supplies its launcher, readable model files, placement arguments and status requirements. Both serve chat and status over a private connection.
- The composer offers Auto (default), Off, Low, Medium, High and Extra high. Auto uses the runtime default. Both Qwen4 runtimes use High for Medium.
- During a cold start, one percentage covers both stages. File preparation by bytes accounts for 0–50%. The display holds at 50% until Windows reports weight-loading bytes or macOS reports warm-up steps, then advances toward 100%.
- Core reserves 75% of host memory for inference. The default context limit is 65,536 tokens. During generation, Technical Details shows the prompt and generated token count for the selected run.

## Code Map

```text
packages/shared    versioned contracts (Zod only)
packages/core      workspace catalog, sessions, agent loop, daemon, policy, audit, inference
packages/workers   inference client, microVM launchers, guest agent, guest image
packages/desktop   Tauri and React app, packaging; UI in 28 languages in src/i18n, OS language by default; agent answers use the selected language
packages/cli       daemon health client
packages/eval      fixtures, platform gates, golden tasks, model comparison
prompts/           agent, command, skill, and system prompts
site/              website, admin, and blog; page copy in 28 languages in site/locales, served under /<code>/ addresses
```

- State is one schema-versioned SQLite catalog, plus immutable content-addressed artifacts and per-session workspace manifests. To change the schema, add the next numbered migration in `packages/core/src/workspace/migrations/`. Never edit an existing one.
- Change these files together: the guest library manifest, `packages/workers/images/agent/capabilities.json`, the guest build recipe, and `compliance/inventory.json`.
- `pnpm check:source` limits each source file to 300 lines. Biome limits each function to 40 lines, cognitive complexity 10, and four parameters.

## Decisions

- Local and offline first: no account, no cloud dependency, no silent cloud fallback, no telemetry.
- Ship a generic file agent first, not a document pipeline.
- Hostile files and agent code run only in the no-network microVM. GPU inference stays host-native inside an OS sandbox.
- Core is TypeScript on Node.js. Rust and Swift own only OS capabilities.
- The desktop is Tauri v2 and React with a thin Rust host. This replaced an earlier Electron plan.
- Sampling follows the [Qwen4 model card](https://huggingface.co/Qwen/Qwen4-35B-A3B#best-practices). With thinking on, the default temperature is 1. With thinking off, the temperature is 0.7. Structured generation and image inspection use the off settings. There is no separate output token limit.
- Product contracts do not depend on one model family. Each model, runtime, and hardware combination is certified on its own.
- Garden Desk is licensed Apache-2.0. Contributions use a DCO sign-off with no CLA.

## Possible Next Work

None of this is active. Each item needs an owner request.

- Document intelligence: parsing, OCR and layout, retrieval, citations, and deterministic checks.
- Legal, accounting, and medical administration workflow packs chosen from real use.
- An office appliance with accounts, permissions, backup, and audit.
- Linux support.
