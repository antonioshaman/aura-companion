# Aura Local AI

Use this mode on a single-operator self-hosted installation. The installation owner supplies the computer, model storage and electricity. Opening a hosted Aura page on a laptop does not move computation to the laptop. For laptop inference, run your own copy of Aura and Ollama there, or explicitly configure your own private model host.

## Start from npm

Install Bun, Node.js and Ollama on your machine. Choose an existing project and run the following command in its directory. Set `OLLAMA_NO_CLOUD=1` on the Ollama service for local-only inference.

```bash
COMPANION_LOCAL_AI=1 COMPANION_LOCAL_ROOT="$PWD" bunx aura-companion@latest serve --host 127.0.0.1
```

Open the address printed by Aura and choose **Local · Free**. Use **Full Local** for a Qwen Council without external review. Hybrid and Lite can share data with an external reviewer after confirmation.

## Start from this checkout

Use a regular project folder on the machine running Aura. On Windows run Aura in WSL2. Use a project with an ordinary Git directory or no Git metadata. Protect your Aura access token. Anyone with access to this installation shares its local history and can approve actions.

1. Install [Ollama](https://ollama.com/download) on your own machine. Set [OLLAMA_NO_CLOUD=1](https://docs.ollama.com/faq#how-do-i-disable-ollama-s-cloud-features) **on the Ollama service** and restart it. For a foreground instance with no existing daemon, run `OLLAMA_NO_CLOUD=1 ollama serve`. The app cannot verify the environment of another process.
2. Build the client once on your own machine with Bun and Node installed. In the repository's `web` directory run `bun install --frozen-lockfile` and `bun run build`.
3. Start Aura from that directory, substituting the absolute path of your project.

```bash
COMPANION_LOCAL_AI=1 COMPANION_LOCAL_ROOT="$HOME/projects/example" \
  bun bin/cli.ts serve --host 127.0.0.1
```

For a managed process set these variables on the Aura service and restart it. Leaving the switch unset disables all local operations. The feature is unavailable in managed multi-user authentication mode.

4. Visit the local Aura address. Choose **Local · Free** during setup or on New Session. The local workspace opens directly in the main area. Use Change provider to return to the cloud provider picker. Verify the model host and project path before sending. Download a model or select one you already installed. An initial download needs internet access and explicit confirmation. See the [Qwen4 model sizes](https://ollama.com/library/qwen4/tags). Smaller options include Qwen3 1.7B, 4B and 8B.
5. For an offline check, disconnect public internet after installation and send a short message. Reopen Local AI and select the chat in **Local history**. If you use a private model host, keep its private connection available.

## Optional private inference

The default endpoint is `http://127.0.0.1:11434`. Set `COMPANION_OLLAMA_URL` on Aura to an HTTPS origin with a private IPv4 or Tailscale address and a trusted certificate. Alternatively, forward a port over an authenticated SSH tunnel and use a loopback URL with `COMPANION_OLLAMA_TUNNEL=1`. That flag suppresses local hardware estimates for forwarded connections. Keep Ollama private. Public addresses, DNS names other than localhost, embedded credentials and redirects are refused.

Messages and approved tool outputs travel to the configured model host. Files and commands remain on the Aura machine. The operator must trust the destination to run locally. Neither a browser nor a remote API response can attest to physical ownership or offline execution. For strict offline environments, also restrict outbound network access. Other Aura features, including cloud sessions and updates, retain their own network behavior.

## Limits and safety

- Hardware fit is approximate. Disk estimates use the Aura process's model directory or home volume. Verify actual free space if Ollama stores weights on another volume. A model's context length and GPU usage affect memory.
- Chat is text-only by default. Select Agent explicitly to offer tools to a model reporting tool support. Returning to a conversation in the same tab can restore Agent mode. Review the exact arguments. Approval is single-use, expires after five minutes and is lost on restart. In a standard chat, deciding a model tool request starts one text-only follow-up. The native tool result is paired with the original call and its arguments. Restarting does not retry pending actions. A failed operation may require checking the project before retrying.
- Tools list folders, read small text files, create files and replace a unique text match. A restricted terminal supports `pwd`, `git --version`, `git branch --show-current`, `git rev-parse --short HEAD` and `git ls-files`. Arbitrary shell commands, links, Git worktrees with a gitfile, hidden files and recognized secrets are restricted. Secret detection cannot identify all sensitive data.
- History lives under `COMPANION_HOME/local-ai` (by default `~/.companion/local-ai`). It is stored as plain text with restricted permissions, scoped by project root and endpoint. Limit 50 conversations per scope and 512 KiB per conversation. Removing a model preserves conversations. A changed model digest requires a new chat. Use **Delete conversation** to remove individual chats.
- One active operation per installation. A stopped stream can leave an interrupted entry. Refresh before retrying. No automatic transfer to Claude, Codex or a paid fallback. External Council review requires explicit consent.

## Model selection and measurements

The initial suggestion prefers an installed model that fits the short-context estimate, then larger fitting catalog options within a conservative size cap. Intel Core hosts without detected NVIDIA graphics are capped at 5.2 GB for suggestions. Manual selection stays available. A known shortage including the 1 GB reserve blocks downloads at inventory and pull time. Unknown space and a private endpoint cannot provide that guarantee. If Ollama uses another disk, configure OLLAMA_MODELS on Aura to match.

Test speed sends a fixed, tool-free request for up to 64 generated tokens to the selected installed model. It uses no files or conversation history. Generation speed is eval_count × 1e9 / eval_duration, excluding prompt evaluation and loading. During longer operations the optional Ollama /api/ps probe reports the matching model allocation and GPU portion, not system-wide utilization. Samples start after 1.2 seconds, recur 2.5 seconds after each response and stop on completion or cancellation. Short generations may have no sample. Missing statistics never trigger a cloud fallback.

## Local Qwen Council (Lite)

On an opted-in installation, select **Council Mode → Local Qwen + Codex** or **Local Qwen + Claude** inside Local AI. These choices also follow the existing Claude pairs in the Claude session selector. Choose an installed Qwen model. The review runs through the corresponding signed-in CLI on the Aura host. Missing binaries or disabled Council/observer layers prevent selection. CLI discovery does not verify account validity. Codex requires a current CLI with support for isolated exec and its own signed-in profile. The reviewer may use subscription quota or incur charges.

This is per-turn review. Local Qwen remains responsible for generating code and proposing actions. Each send requires consent to share the question and final answer, which may quote project data. After a tool proposal, review waits for a decision and the model's follow-up. Aura runs one headless reviewer in a separate temporary directory, passing these two texts through stdin with known secret patterns masked. The review is displayed and stored separately. It is not automatically executed, fed back to Ollama or used to grant permissions. No retry or alternate reviewer on error. To keep everything local, leave Council off.

The Claude-led session groups retain their existing filesystem checkpoint protocol. The Qwen workflow evaluates answer text, not the contents of the actual working tree. Verify proposed code using the project's tests.

## Local Council pipeline

[Local Council guide](../local-council-preview.md) covers the nine user-initiated stages. The Preview 4 protocol remains available as Lite. The server validates the optional send field `pipeline` against the Council layer and the selected Qwen model. Full Local rejects external review fields. Hybrid requires per-turn consent except for local memory commands. Decisions inherit their scope only from the server's one-use in-memory proposal. Each approved implementation write is persisted before a reviewer call and a failed checkpoint pauses implementation. The next local step sees the review as evidence. Restoring history never recreates authority.

The local adapter implements commands directly in local-pipeline.ts, without a CLI group or arbitrary skill execution. local-experts.ts runs ten independent Ollama generations and one synthesis with bounded concurrency. The COMPANION_LOCAL_EXPERT_CONCURRENCY override accepts 1 through 10. local-knowledge.ts uses fixed project stores. Local-only records are excluded from direct reviewer history. Answers generated from private inputs can still contain that information. The observer operates in a temporary directory on bounded excerpts without project tools. Test audits do not run project code.

### Manual tests and automatic notes

Manual shell tests are disabled by default in the npm package. Set `COMPANION_LOCAL_TESTS=1` to enable them for a direct loopback connection on a trusted single-user host. The Mac preview launcher sets this option by default. Agent /test requires an explicit one-time confirmation. The working directory is checked against the configured root. The shell runs with account privileges outside a sandbox. Stop or timeout signals the process group. Output is capped and stored in local history. Manual test commands and raw results stay out of subsequent model prompts. See the [Russian testing guide](../local-council-preview6.md).

Local history snapshots include derived, unverified notes by default. COMPANION_LOCAL_MEMORY=0 disables automatic notes. Closing a view sends a best-effort finish request. Project and Ollama host scope constrain /prime recall. Use /learn for explicit project knowledge. Tab memory preserves drafts across switches without transferring conversations or permissions to another provider.
