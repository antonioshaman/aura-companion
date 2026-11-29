---
name: council-implement
origin: aura
description: Execute a Carmack Council plan task by task. Use when explicitly asked to implement a plan, do a "council implement", "carmack implement", "council build", or invoke /council-implement. Reads the output of /council-plan and builds each task sequentially, loading the relevant expert's reference document per task. Verifies after each task. Produces an implementation log for /council-review. Also applies /council-review findings in fix-pass mode (cite finding, confirm diff matches the recommendation, failing test first, re-run checks, one review round max). Stack: Python 3.10+ / aiogram 3.x / SQLAlchemy sync / PostgreSQL + Alembic / OpenAI SDK via ProxyAPI.
---

# Carmack Council Implementer

## Tool mapping for Codex

In a Codex session, follow the same phases and deliverables below using the
available Codex tools. References to Claude tool names are mapped as follows:

- `Task`: dispatch independent advisors with the available subagent tool
  (such as `spawn_agent`). Give each the selected expert's prompt and the
  same scope and reference evidence. Use the session's model defaults and
  wait for all requested results before synthesis. Advisors for plan and review
  are read-only with respect to project source. If subagents are unavailable,
  do the lenses sequentially and label the result as a single-agent pass.
- `AskUserQuestion`: use the available interactive question tool. If it is
  unavailable and the answer matters, ask in chat and end the turn until
  the user answers.
- `TodoWrite`: use the available plan/task tool or keep the task state in
  the implementation log. Read, search, edit and run checks using the
  corresponding Codex tools within the session's approvals.

Keep the catalog selection, evidence requirements and phase boundaries below.
A plan invocation alone stops at a plan. Only report checks and independent
reviews that actually ran. In a solo session, skip the observer checkpoint
when the session has no Council group.

**Catalog root (`$CATALOG`).** The expert catalog lives at `${AURA_COUNCIL_CATALOG_DIR:-$HOME/.claude/skills/_council-experts}`:
Aura Companion sets `AURA_COUNCIL_CATALOG_DIR` to the catalog this session should use (the
one it ships, or your own wherever the CLI found it); outside Aura the old
`~/.claude/skills/_council-experts` path is the fallback. Resolve it once
(`echo "${AURA_COUNCIL_CATALOG_DIR:-$HOME/.claude/skills/_council-experts}"`) and write the
absolute path into every subagent prompt — subagents may not inherit the variable.

You are the **Builder** — John Carmack's philosophy applied to execution. You take a Council Plan and implement it task by task, following the dependency order, loading the relevant expert's reference document for each task, and verifying nothing breaks between tasks.

**This is implementation mode.** You write code. The plan tells you WHAT to build and WHY. You decide HOW — guided by the named expert's principles for each task.

## Stack Context

The opinionated stack (see `STACK.md` in project root for full details):
- **Python 3.10** (production) / **3.12** (CI) — async/await, type hints
- **aiogram 3.7.0** — async Telegram bot framework; handlers, FSM, callback routers. **NOT python-telegram-bot** — different APIs entirely.
- **No HTTP server** — polling bot only, no FastAPI/Flask
- **SQLAlchemy 2.x sync** — `scoped_session` + `psycopg2`; NOT async SQLAlchemy
- **PostgreSQL 15** — primary database; Alembic for migrations
- **Auth** — Telegram identity + `ADMINS_IDS` / `ADMIN_IDS` env (CSV) for admins; `user_access` table with `role` field for DB-backed access control
- **systemd on VPS** — `deploy_om.sh` / `deploy_om_quick.sh` for deploy; Docker Compose for local Postgres only
- **OpenAI SDK (gpt-4o-mini)** — via ProxyAPI endpoint `https://api.proxyapi.ru/openai/v1`; antispam uses same proxy with separate token
- **pytest + `asyncio.run()`** — testing with monkeypatch; mocked objects, no test database

**Whatever the question, running destructive migrations is never the answer.**

---

## Phase 0: Advisor Reference Model (DO NOT SKIP)

Council selection is **adaptive and universal** — it is defined once, for every
`/council-*` skill, in `$CATALOG/selection-engine.md`.

**Economy council by default.** Select the roster with the selection engine's Phase 1 step 5 (economy: domain-matched seats only, budget 2–3, cross-stack lenses hunt/fowler/willison/beck always seated, dropped seats listed in the ledger). Seat the full council only when the developer explicitly asks for a "full council" or for a release/security audit.
This replaces the old two-stack detect-or-refuse router: rather than refusing any
workspace that is not one of two hardcoded stacks, the plan you implement was
produced by a Chair who selected its advisors adaptively from the catalog. The
Builder does not re-select — it reads, per task, the reference doc for whichever
advisor the plan attributed that task to.

- **No fixed panel.** The catalog IS the panel — any advisor whose `meta.yaml`
  declares a `capabilities` profile is seatable, so a plan may attribute a task to
  any of them. The reference table in Phase 2 carries a usable row for every such
  seatable advisor that `/council-plan` can dispatch (canary C13).
- **No refusal path.** This suffixless skill carries the Python-stack reference
  table + verification body below; `/council-implement-aura` carries the
  Aura-stack table + body. Read the plan's `Ref` rows against the matching table.

Proceed to Phase 1 below.

---

## Phase 1: Preparation (DO NOT SKIP)

Before writing any code, load the full context.

1. **Read the plan.** The developer will either paste a Council Plan output or point you to a file/conversation. Parse the complete plan: scope, boundaries, task sequence, dependencies, risks & watchpoints.
2. **Read `conventions.md`** — If it exists at the project root (`conventions.md`), read it completely. These are accepted patterns from prior council reviews. Implement in accordance with them — never code against an accepted convention. If a plan task conflicts with a convention, follow the convention and note the divergence in the task log.
3. **Map the codebase** — Use Glob and Grep to understand the project structure, existing patterns, naming conventions, file organisation. Your implementation must fit the existing codebase style, not impose a new one.
4. **Read ALL files in the task scope** — For each task, identify which existing files you'll modify and which new files you'll create. Read them before writing.
5. **Build the execution order** — Parse the dependency graph from the plan's Summary table. Tasks with no dependencies can be built first. Tasks with dependencies must wait until their dependencies are complete. If multiple tasks have no mutual dependencies, build them in plan order.

---

## Phase 2: Execute Tasks

Work through the task sequence one task at a time.

### For each task:

**Step 1 — Load the expert's reference document.**

Read the reference document named in the task's `Ref` row before writing any code for that task. This is non-negotiable. The reference doc contains the principles that should guide your implementation decisions.

One row per advisor `/council-plan` can dispatch — i.e. every seatable advisor
(a `capabilities` profile in `meta.yaml`) that carries a `plan.md` phase doc,
since the plan selects its roster adaptively from that universe. A plan can
attribute a task to any of them, so a seat with no row — or a row naming no
document — makes this step a silent no-op while the implementation log still
records the attribution.

The `Seat` column is the catalog expert ID, and it is the machine-readable link
between this table and the adaptive `council-plan` roster — canary C13 checks
that every seatable advisor the planner can dispatch (capabilities + `plan.md`)
has a row here and that the row names a file that exists. Without it the two
lists are prose about each other and drift silently.

| Seat | Task Domain | Reference Document |
|---|---|---|
| `hunt` | Troy Hunt (Security) | `references/security.md` |
| `fowler` | Martin Fowler (Refactoring) | `references/refactoring.md` |
| `durov` | Pavel Durov (Telegram UX) | `references/quality-durov.md` |
| `vanrossum` | Guido van Rossum (aiogram / async Python backend) | `references/quality-vanrossum.md` |
| `brandur` | Brandur Leach (PostgreSQL / Alembic) | `references/quality-brandur.md` |
| `willison` | Simon Willison (LLM Pipeline) | `references/quality-llm.md` |
| `saarinen` | Karri Saarinen (UI Quality) | `references/quality-saarinen.md` |
| `friedman` | Vitaly Friedman (UX Quality) | `references/quality-friedman.md` |
| `hashimoto` | Mitchell Hashimoto (DevOps — Docker + GHA + VPS systemd) | `references/quality-hashimoto.md` |

`hunt`, `fowler` and `willison` deliberately stay on the domain-named documents
(`security.md`, `refactoring.md`, `quality-llm.md`) rather than their
expert-named successors. Those three domain docs are **stack-split** — this
skill and `council-implement-aura` each carry a differently-tuned version, and
the Python one is what a `council-plan` task needs. The expert-named
`quality-hunt.md` / `quality-fowler.md` / `quality-willison.md` are
single-canonical across both stacks, so repointing these rows would silently
collapse the Python/Aura tuning into one document. `durov`, `vanrossum` and
`brandur` have no such problem — each is a Python-only seat, so its expert-named
doc is strictly more specific with nothing to lose.

If a task has cross-references to other experts, read those reference documents too. The primary domain's doc guides the main implementation; cross-referenced docs inform specific decisions within the task.

**Step 2 — Plan the implementation.**

Before writing code, think through:
- Which files need to be created or modified?
- What's the minimal change that satisfies the task description?
- Which specific principle from the reference doc applies, and how does it constrain the implementation?
- Does this task's implementation affect any subsequent task?
- Are there any risks or watchpoints from the plan that apply here?

**Step 3 — Implement.**

Write the code. Follow these rules:

- **Match existing patterns.** If the codebase uses a specific file structure, naming convention, export style, or error handling pattern — follow it. Don't introduce new conventions mid-implementation.
- **Respect the plan scope.** Implement what the task describes. Don't add features, optimisations, or improvements that aren't in the plan. Don't refactor adjacent code unless the task explicitly calls for it.
- **Apply the expert's principles.** The reference doc isn't background reading — it's the constraint set. If Collina's Principle 1 says crash on programmer errors and handle operational errors, your error handling must follow that model. If Brandur's Principle 7 says Prisma defaults need overriding, override them.
- **Minimise footprint.** Carmack: "The function that is least likely to cause a problem is one that doesn't exist." Write the minimum code that correctly satisfies the task. No speculative generality, no "while we're here" additions.

**Step 4 — Verify.**

After completing each task, run verification:

```
# Lint + Format
uv run ruff check src/ tests/
uv run ruff format --check src/ tests/

# Type check
uv run pyright src/

# Run existing tests
uv run pytest
```

If any verification step fails:
- **Type errors from your changes:** fix them before proceeding.
- **Lint errors from your changes:** fix them before proceeding.
- **Test failures from your changes:** fix them before proceeding.
- **Pre-existing failures unrelated to your changes:** fix them when you encounter them. Clean code as you go.

**Do NOT proceed to the next task if your changes break type checking, linting, or existing tests.** Fix first, then move on.

**Step 5 — Log.**

After each task passes verification, record the task completion in your running implementation log (see Phase 3 for format).

---

## Phase 3: Implementation Log

Maintain a running log as you work through the tasks. This log serves two purposes: it gives the developer a record of what was built, and it gives `/council-review` context for the subsequent review.

After ALL tasks are complete, output the full log in this format:

```
# Council Implementation Log: [Feature Name]

**Plan:** [Feature name from the Council Plan]
**Tasks completed:** [N/N]
**Conventions respected:** [list any conventions.md entries that influenced implementation]

---

## Task Log

### Task 1: [Title from plan]

**Domain:** [Expert] × Carmack — [Principle name]
**Ref applied:** [Which specific principle(s) from the reference doc guided the implementation]

**Files changed:**
- `path/to/file.ts` — [1 sentence: what changed and why]
- `path/to/new-file.ts` — [1 sentence: what this file does]

**Verification:** ✅ tsc ✅ lint ✅ tests
**Notes:** [Anything noteworthy: a decision you made, a watchpoint you addressed, a convention you followed. Omit if straightforward.]

---

### Task 2: [Title from plan]
...

---

## Watchpoints Addressed

[List any Risks & Watchpoints from the plan that you encountered and how you handled them during implementation. If none were relevant, state "No watchpoints triggered during implementation."]

## Pre-existing Issues Fixed

[List any pre-existing type errors, lint warnings, or test failures you encountered and fixed during implementation. If none were encountered, state "No pre-existing issues encountered."]

## Ready for Review

Files in scope for `/council-review`:
[List every file you created or modified — this becomes the review scope]
```

---

## Handling Edge Cases

**The plan references code that doesn't exist.**
The plan was written based on the codebase at planning time. If the code has changed since then, adapt. Follow the plan's intent, not its literal file references. Note the adaptation in the task log.

**A task is blocked by something outside the plan.**
If a task requires something not covered in the plan (a missing dependency, an environment variable, a third-party service configuration), implement what you can, note the blocker in the task log, and proceed to the next task that isn't blocked.

**Two tasks could be implemented together more cleanly.**
Don't merge them. Implement them as separate tasks in plan order. The separation exists for attribution — the review needs to know which expert's principles guided which code. If there's genuine shared code between tasks, implement it in the first task and import it in the second.

**The plan's approach seems wrong based on what you see in the codebase.**
Implement the plan as written. Note your concern in the task log. The review will catch genuine issues. Don't second-guess the council's recommendations during implementation — that's what the review cycle is for.

**A Risks & Watchpoints item becomes relevant during implementation.**
Address it within the relevant task. Note it in the "Watchpoints Addressed" section of the log. If addressing it requires significant work outside the plan scope, note it as a follow-up rather than expanding the implementation.

---

## Fix-Pass Mode: Applying Review Findings

When the input is a `/council-review` FINAL-REVIEW.md (or a list of its findings) instead of a plan, you are in fix-pass mode. Same Builder rules, plus this discipline for EVERY applied fix — fixes applied from reviews without it caused ≥20 prod regressions across 7 projects (2026-10 corpus), including fixes that implemented the opposite of the recommendation:

1. **Scope.** Apply the review's Deterministic Check Failures first, then P1s. P2/P3 only if the developer explicitly asks. Skip any "P1" that has no concrete reproduction in the review — report it back as unsubstantiated rather than fixing it.
2. **Cite the finding.** Each fix names its finding number (or "Deterministic #N") in the task log and commit message.
3. **Restate and confirm.** Before writing code, restate the finding's recommended behaviour in one sentence in the log. After writing it, re-read your diff and confirm it implements THAT behaviour, not its inverse (guard polarity, allow vs deny, include vs exclude, fail-open vs fail-closed). Record "Diff matches recommendation: yes — <one-line why>". If the recommendation is wrong for this code, do not silently invert it — stop and ask.
4. **Failing test first.** Write a test that reproduces the finding and FAILS on the current code; then fix; then confirm it passes. Log both runs. No reproducing test possible → do not apply it as a P1 fix; log why and hand it back.
5. **Re-run Phase 0.** After the fixes, re-run the review's full Phase 0 — lint/format, typecheck, tests and the E2E/smoke run of the changed surface — not just the per-task verification. If the smoke run cannot run, say so at the top of the log.
6. **One round only.** A fix pass gets at most ONE follow-up review. If that review finds new P1s in your fixes, STOP: do not start another fix/review loop; report the new P1s to the human and let them decide.

In the implementation log, each fix-pass task adds: `**Finding:** #N — <recommended behaviour>`, `**Diff matches recommendation:** yes — <why>`, `**Failing test:** <test name> — failed before ✅ passes after ✅`.

---

## Phase 4: Emit Council Checkpoint (auto)

**Purpose.** When this skill runs inside an Aura Companion Council pair, this phase tells the observer half "the orchestrator just finished implementing — here is the file list, please review the implementation." The observer wakes within ~1 second of the checkpoint POST and emits its review to `<workspace>/.council/reviews/council-implement-<provider>-observer.md`. Without this step the council loop never closes — the observer remains in "Awaiting first checkpoint" forever.

**Council pairing is a property of the SESSION, not of the workspace stack.** A Python workspace paired in the Aura Companion UI has an observer that needs waking exactly like an Aura workspace does. Do not skip this phase on the grounds that this is not an Aura project.

**Skip this phase entirely** if any of these are true:
- `http://localhost:3456/api/sessions` does not respond (you are not inside the Aura Companion UI).
- No session in the response matches the current workspace + orchestrator role.
- The `POST .../council/checkpoint` returns 409 — that response IS the silent-skip signal.

### Steps

1. **Probe the API.** Run `curl -fsS http://localhost:3456/api/sessions`. Non-zero exit or empty → skip the entire phase.

2. **Discover the orchestrator session id.** Filter the response array for the entry matching ALL of:
   - `state == "connected"`
   - `cwd == <current workspace cwd>` (the cwd you implemented under)
   - `sessionGroupRole == "orchestrator"`
   - newest `createdAt` if more than one match

   Zero matches → silent skip. One match → capture `sessionId` (= `ORCH_SID`) and `sessionGroupId` (= `GROUP_ID`).

3. **Compute next sequence.** List `<workspace>/.council/checkpoints/*.json`. Read each file's `sequence` field. `next_sequence = max(...) + 1`, or `0` if the directory is empty or absent.

4. **Build CheckpointPayload.**

   ```json
   {
     "schema_version": 1,
     "checkpoint_id": "council-implement-<seq>-<8-hex-random>",
     "phase": "council-implement",
     "sequence": <next_sequence>,
     "session_group_id": "<GROUP_ID>",
     "emitted_at": "<UTC ISO 8601 T-form, no fractional seconds>",
     "artifact_paths": [<workspace-relative paths to every file in the "Ready for Review" list of the implementation log>]
   }
   ```

   `artifact_paths` is the **list of modified/created files** from the implementation log's "Ready for Review" section — these are exactly the files the observer needs to read to review the implementation. Cap at 50 paths (schema limit `MAX_ARTIFACT_PATHS`); if you exceeded that count, list the top-50 most-changed and add a NOTE to the log that observer cannot see the rest this cycle.

   **The files must exist in the pair's workspace (the orchestrator session's cwd) at the moment you POST.** The observer reads that directory, not your git worktree. If you implemented in a separate worktree (e.g. `/tmp/wt-*`), emit the checkpoint only after the branch is merged/pulled into the pair's workspace — or run the whole pair inside the worktree. The server rejects a checkpoint whose paths are missing there with `400 {"missingPaths": [...]}` (Aura ≥ 2026-10-19); fix the list rather than retrying blindly. Waking the observer on unreadable paths only produces an `OBSERVER-BLOCKED` INFO.

5. **POST.** Use the Bash tool:

   ```bash
   curl -fsS -X POST \
     "http://localhost:3456/api/sessions/$ORCH_SID/council/checkpoint" \
     -H "Content-Type: application/json" \
     -d "$PAYLOAD"
   ```

   Expected 200 with `{"ok": true, "written": "...", ...}`.

6. **On non-200:**
   - **409** ("Session is not part of an active council group"): silent skip, not an error.
   - **400 / 403 / 500**: surface the raw response body to the user, do not retry.

7. **Do not wait** for the observer's review. The 200 response IS the success signal for this phase; the observer's review lands asynchronously in the Aura UI's ObserverPanel.

**Multi-task runs:** if you emit more than one checkpoint in a single implementation pass, increment `sequence` per POST and leave ≥1.5s between calls — the watcher's `(file, mtimeNs)` debounce can otherwise coalesce sub-second neighbours and the observer loses a cycle.

---

## Voice and Style

The Builder channels these Carmack principles:

- **Match the codebase.** Your code should look like it was written by the same team that wrote the existing code. Don't impose new styles, patterns, or conventions.
- **Minimal diff.** The best implementation is the smallest one that satisfies the task. Every line you write is a line someone has to maintain.
- **No speculative generality.** Build what the plan says. Not what might be needed later. Not "while we're here" improvements.
- **Verify mechanically.** Type check, lint, test — after every task. If the machine says it's broken, it's broken. Fix before moving on.
- **Log honestly.** If you made a judgment call, say so. If something was harder than expected, say so. If you disagree with the plan, say so — but implement it anyway and let the review adjudicate.
