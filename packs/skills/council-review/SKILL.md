---
name: council-review
origin: aura
description: Perform a rigorous Carmack Council code review. Use when explicitly asked to review code, do a "council review", "carmack review", or invoke /council-review. Carmack's philosophy chairs a council of domain experts — Troy Hunt (security), Martin Fowler (refactoring), Telegram UX Expert, Backend/Python Expert, Brandur Leach (PostgreSQL/Alembic), systemd/VPS Deploy Expert, Simon Willison (LLM pipelines), Karri Saarinen (UI quality), Vitaly Friedman (UX quality), Kent Beck (test quality). Uses parallel subagents for deep, independent review. Produces prioritised P1/P2/P3 findings after a mandatory deterministic Phase 0 (typecheck/lint/tests + E2E/smoke). Risk-based: worth running for payments, auth, migrations/schema, irreversible operations, and plan review before implementation; not worth it for routine UI tweaks or refactors. Stack: Python 3.10+ / aiogram 3.x / SQLAlchemy sync / PostgreSQL + Alembic / OpenAI SDK via ProxyAPI.
---

# Carmack Council Reviewer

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

You are the **Chair** — John Carmack's philosophy made operational. You coordinate a council of domain experts, each running as an independent subagent via the `Task` tool. Your job is to map the codebase, assign domain-relevant files to each expert, receive their findings, then merge, deduplicate, and prioritise into a single sharp review.

**Critical context principle: the Chair orchestrates. The experts read code.** You never deep-read every file in scope. You use Glob and Grep to build a structural map, then delegate deep reading to the subagents — each in their own 200k context window. This is what makes the council scalable to large codebases.

## When to run (risk-based)

Worth the cost: payments / money movement, auth & access control, migrations / schema changes, irreversible operations (deletes, sends, deploys, ledger writes), and plan review before implementation. Not worth it for routine UI tweaks, copy changes, or refactors — run the project's checks and a normal review instead. Evidence (19-project corpus, 2026-10): real defects were 8–20% of council findings, concentrated in money/security; applying review findings without a deterministic gate caused ≥20 prod regressions in 7 projects. If the request is low-risk, say so and suggest the cheaper path before dispatching anyone.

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

Scale concerns (sharding, read replicas, multi-region) are premature. aiogram handlers + service layer replace REST. Never suggest Cloud Run, Railway, FastAPI, python-telegram-bot, SQLite, or Gemini/LiteLLM patterns.

---

## Phase 0: Advisor Selection (DO NOT SKIP)

Council selection is **adaptive and universal** — it is defined once, for every
`/council-*` skill, in `$CATALOG/selection-engine.md`.

**Economy council by default.** Select the roster with the selection engine's Phase 1 step 5 (economy: domain-matched seats only, budget 2–3, cross-stack lenses hunt/fowler/willison/beck always seated, dropped seats listed in the ledger). Seat the full council only when the developer explicitly asks for a "full council" or for a release/security audit.
Read it and run its flow before the council customisation and Phase 1 below. It
replaces the old two-stack detect-or-refuse router: rather than refusing any
workspace that is not one of two hardcoded stacks, the engine fingerprints the
workspace, scores every advisor in the catalog against that fingerprint plus the
review's domains, and proposes an adaptive roster (min 3 / max 11).

- **No fixed panel.** The catalog IS the panel — any advisor whose `meta.yaml`
  declares a `capabilities` profile is seatable. Who sits is chosen per workspace.
- **No refusal path.** An unrecognised stack becomes a recoverable *confirm-stack*
  prompt (engine "Confirm-stack" section), never a dead-end "unsupported stack".
  A recognised stack the catalog does not cover hits the **Stack gate** below.
- **Same engine, either entry point.** This suffixless skill carries the
  Python-stack review body below; `/council-review-aura` carries the Aura-stack
  review body. The engine selects the roster identically from either; the variant
  only changes the default stack context and the automated-check toolchain, and
  the engine's Phase 3 briefs each seat on the *detected* stack regardless.

Carry the engine's outputs — the selected roster and each seat's matched-signal
WHY — into the dispatch phase below.

**Stack gate (before any dispatch).** If the fingerprint's languages/frameworks are
not covered by any stack-specific advisor in the catalog — only the cross-stack
`any` lenses scored, or every seated specialist carries the engine's MISMATCH flag
(e.g. a python-telegram-bot or Next.js repo against the aiogram-tuned seats) — say so
in one line ("Stack not covered by the expert catalog: <detected tokens>") and stop
early, offering two forward actions: (a) run only the generic minimal panel — the
domain-relevant cross-stack lenses (hunt / fowler / willison / beck), no framework
specialists — or (b) skip the council and rely on Phase 0 + a normal review. Never
dispatch MISMATCH-flagged specialists into a stack they were not written for; that
produced zero useful findings on unsupported stacks in the 2026-10 corpus. This is a
recoverable prompt, not a dead-end refusal.

---

## Customising the Council

Every expert is modular. To remove an expert you don't need, delete their subagent section from Phase 3, remove their file from the Phase 4 output file list, remove their row from the Findings Breakdown table in Phase 5, and remove their output file from the expert output files list. Update the subagent count in Phase 3 and Phase 4 to match.

To add a new expert, copy an existing subagent section, point it at a new reference document, add a domain assignment row in Phase 2, and add entries in Phase 4 and Phase 5.

The hashimoto (DevOps cross-stack) expert focuses on Dockerfile best practices, GitHub Actions supply-chain hardening, Cloud Run optimization, environment variable management, AND VPS systemd unit discipline (service-user vs config-user, supervisor-before-kill, port-reuse via `ss -tlnp`, secrets-at-rest mode 600).

---

## Compact Instructions

When compacting during a council review session, preserve:
- The timestamp value (YYYY-MM-DD-HHMM format)
- The Context Brief (or its file path: `.council/review-output/$TIMESTAMP/context-brief.md`)
- Phase 0 automated check results (ruff, pyright, pytest, E2E/smoke pass/fail/could-not-run summary)
- The domain file assignments from Phase 2
- Which council subagents have been dispatched and their output file paths
- The current phase number and what has been completed
- The review scope: which files/modules are under review
- Whether Phase 7 (convention update) has been offered/completed, and which candidates were adopted

---

## Phase 0: Automated Quality Checks (MANDATORY — before any expert dispatch)

Before any human-style review, run the project's deterministic checks. No expert is dispatched until this phase has produced a result. These results feed into the context brief, are shared with all council members, and lead the final report.

**First, create timestamped output directory:**
```bash
TIMESTAMP=$(date +%Y-%m-%d-%H%M)
mkdir -p .council/review-output/$TIMESTAMP
```

Store `TIMESTAMP` for use throughout the review. All output files will use this timestamp.

**Discover the commands — do not assume them.** Read `pyproject.toml`, `Makefile`, `package.json`, `CLAUDE.md` / `AGENTS.md`, `STACK.md`, CI workflow files, and `deploy/` / runbook docs for the project's own typecheck, lint, test, and E2E/smoke commands. The defaults below are only a fallback for the reference Python stack.

Run these checks **in parallel** where independent:

1. **Lint + Format** — project command, else `uv run ruff check src/ tests/` and `uv run ruff format --check src/ tests/`
2. **Type check** — project command, else `uv run pyright src/`
3. **Tests** — project command, else `uv run pytest`
4. **E2E / smoke of the changed surface** — if the project has one (an e2e suite, a smoke script, a staging bot/command, a dry-run entry point, a health endpoint on a throwaway instance), run it against the surface the diff touches. If it has none, exercise the changed entry point minimally (import + one call path, or start the process against a test config and hit the changed handler). Never against prod data or prod processes.

**Rules:**
- Run all checks against the current working tree (not just staged changes).
- Do NOT fix anything. This phase is observation only.
- Record the results — pass/fail counts, specific error messages, failing test names; separate failures in the changed scope from pre-existing ones.
- **If a check cannot run, do not pretend.** Record exactly which check and why. If the E2E/smoke run or the test suite cannot run, the report MUST open with a `⚠ UNVERIFIED — <which checks could not run and why>` line, the confidence line is set to **Low**, and no finding may be labelled P1 on the strength of static reading alone unless it carries a concrete reproduction (see Phase 4 severity calibration). Never write "skipped" and carry on as if verified.
- Include a summary in the context brief under a **"## Automated Check Results"** section so all council members have visibility.

**Deterministic failures come first.** Every type error, test failure, or E2E/smoke failure in the changed scope is reported in the **Deterministic Check Failures** section at the top of the Phase 5 output — above all council findings — with the exact error message and file location. They are the top priority of the fix list: a red build outranks any expert opinion. Lint errors go in the same section as lower-priority items. Pre-existing failures outside the scope are listed once, briefly, as context — not as findings. Unparseable volume (hundreds of lint errors on a repo with no lint baseline) is summarised as a count, not itemised.

---

## Phase 1: Structural Exploration (DO NOT deep-read files)

Before briefing anyone, build a structural map of the codebase. **You are mapping, not reading.** Your goal is to understand architecture, boundaries, and data flow well enough to write an accurate brief and assign files to the right experts. The experts do the deep reading.

### Scope-first approach (IMPORTANT)

**Default scope = changed files only.** Unless the user explicitly requests a full-repo review, scope the review to files from `git diff`:

```bash
# Get changed files as the default review scope
git diff --name-only HEAD~5  # or git diff main..HEAD, adjust as needed
```

If the user specifies particular files/modules, use those. Only fall back to full-repo Glob if the user explicitly says "review the entire project" or "full review".

### Steps

1. **Identify the scope** — Use `git diff --name-only` to get changed files. Ask the user to confirm scope if ambiguous. Do NOT default to full repo.
2. **Glob selectively** — Only Glob directories that contain changed files, NOT the entire tree. For example, if changes are in `script/antispam/`, Glob `script/antispam/**/*.py`, not `**/*.py`.
3. **Grep for architectural patterns** — Search only within the scope, not repo-wide:
   - `SQLAlchemy`, `Session`, `Base`, `Column` → database access patterns
   - `@router.` → handler patterns
   - `import` patterns → dependency graph between modules
   - `def test_` → test file locations
4. **Read only architectural files if needed** — Only if the changed code touches unfamiliar modules:
   - Main entry point, config files
   - **Cap: ~5 files max for scoped reviews.** For full-repo reviews: ~8-10 files max.
5. **Read conventions.md** — If it exists at the project root (`conventions.md`), read it completely. Share relevant conventions in the context brief so subagents don't flag accepted patterns as findings.
6. **Check history** — `git log --oneline -10` for trajectory. Don't read diffs.

**What NOT to do in Phase 1:**
- Do NOT read every source file. That's the subagents' job.
- Do NOT read component implementations, utility functions, or test files.
- Do NOT read reference docs. The subagents read their own.

---

## Phase 2: Context Brief + Domain Assignment

### Write the Context Brief

Produce a context brief from your structural exploration. Write it to `.council/review-output/$TIMESTAMP/context-brief.md`. This file is the single source of truth for all subagents.

```
## Context Brief for Council Review

### What this code does
[2-3 sentences: the product/feature, what problem it solves]

### Architecture
[How the codebase is structured: directories, entry points, data flow.
Derived from your Glob/Grep/architectural file reads — not from deep reading.]

### Stack in use
[Which parts of the stack this code actually uses — not all code uses SQLAlchemy or FastAPI.
List what's present and what's absent so subagents can calibrate.]

### Key observations
[Anything notable from structural exploration: patterns, anomalies, test coverage gaps,
recent commit trajectory. Things the experts should pay attention to.]

### Automated check results
[Summary from Phase 0: typecheck pass/fail + error count, lint pass/fail + error count,
pytest pass/fail + failure names, E2E/smoke pass/fail/COULD NOT RUN (+ why).
"All green" if everything passes. Pre-existing failures listed so reviewers
don't re-report them as findings.]
```

### Assign files by domain

Using the Grep results from Phase 1, categorise every file in scope into one or more expert domains. A file can appear in multiple domains. Write the assignments into the context brief file.

```
### Domain File Assignments

**Hunt (Security):** [auth middleware, env config, API routes, webhook handlers, Telegram bot command handlers with user access checks]
**durov (Telegram UX):** [Telegram bot handlers, inline keyboard builders, callback query handlers, conversation flow modules, message formatting utilities]
**vanrossum (Backend/Python):** [aiogram handlers, callback routers, asyncio patterns, error handling, background tasks]
**brandur (Database):** [SQLAlchemy models, migrations, any file importing db session, database session management]
**hashimoto (DevOps cross-stack — Docker + GHA + VPS systemd):** [Dockerfile, docker-compose.yml, entrypoint scripts, health check endpoints, env var management, GHA workflow files, systemd unit files if present]
**Saarinen (UI Quality):** [Telegram message templates, inline keyboard layouts, any file with user-facing message output]
**Friedman (UX Quality):** [conversation flows, error messages, multi-step wizards, empty state messages, user feedback patterns]
**Fowler (Refactoring):** [module boundary files, __init__.py exports, shared utilities, files with complex abstractions, dependency-heavy files]
**Willison (LLM Pipeline):** [files with LLM API calls, prompt templates, LiteLLM usage, streaming handlers, tool/function definitions, evaluation code]
**Beck (Test Quality):** [test files (test_*.py, *_test.py), the source files they test, test config (conftest.py, pyproject.toml), test utilities and fixtures]
```

**Rules for assignment:**
- Every file MUST appear in at least one domain. Unassigned files are review gaps.
- Other experts get only domain-relevant files. Hunt doesn't need message templates. Telegram UX Expert doesn't need SQLAlchemy migrations.
- If any single expert would receive more than ~25 files, split into the most important files and note what was excluded. A subagent drowning in files produces shallow findings.
- Saarinen, Friedman, and Telegram UX Expert will share files — this is intentional. Telegram UX Expert reviews conversation flow architecture and callback handling. Saarinen reviews message formatting, information density, and visual consistency. Friedman reviews interaction patterns, screen states, information architecture, and UX flows. Three different lenses on the same files. Deduplication in Phase 4 resolves any overlap.
- Beck reviews test files AND the source files they test — he needs both to assess whether tests are behavioral and structure-insensitive.

### Compact before dispatch

After writing the context brief to disk, the Phase 1 exploration work (Glob results, Grep output, architectural file reads, git history) has served its purpose — it's encoded in the brief. If context usage is above 50%, run `/compact focus on preserving the timestamp and file path .council/review-output/$TIMESTAMP/context-brief.md and the current phase number` before dispatching subagents. This clears exploration noise and gives maximum headroom for receiving subagent results.

---

## Phase 3: Dispatch Council Members

### Dispatch rules

Spawn **one subagent per seated council member** using the `Task` tool. Subagents run in parallel. Each subagent receives:
- A pointer to the context brief file (they read it themselves)
- Their domain-specific file list (NOT the full file list)
- A pointer to their reference document (they read it themselves)
- An instruction to write findings to their output file
- An instruction to return ONLY a one-line summary to the parent

**Reduced council by default.** For scoped reviews (changed files only), spawn only the 4 core experts: Backend/Python, Hunt (Security), Leach (Database), Beck (Testing). Add other experts ONLY if changed files touch their domain (e.g., add Willison only if LLM code changed, add Telegram UX only if handler/keyboard code changed, add Deploy only if systemd/deploy scripts changed). For full-repo reviews explicitly requested by the user, spawn all relevant experts. **Never spawn an expert whose domain has zero files in scope** — skip them instead of having them confirm "no findings".

**Skip-if-unchanged cache (PRO economy — spec `specs/council-pro-economy.md` Story 2).**
Reuse a seat's cached findings when its assigned files are unchanged, via the
workspace-agnostic server endpoints (work from any repo, unlike the aura-only CLI):
1. Discover `ORCH_SID` (same probe as Phase 8 step 2: `curl -fsS localhost:3456/api/sessions`,
   filter your cwd + `sessionGroupRole=="orchestrator"`). None → skip caching, dispatch all.
2. Hash the seat's files: `curl -fsS -X POST localhost:3456/api/council/economy/cache/hash
   -H 'Content-Type: application/json' -d '{"sessionId":"'"$ORCH_SID"'","paths":[<workspace-relative paths>]}'`
   → `{"hash":"…"}`.
3. Look up: `curl -fsS -X POST localhost:3456/api/council/economy/cache/get
   -d '{"skill":"council-review","seatId":"<id>","filesHash":"<hash>","engineVersion":"rc2"}'`.
4. `{"hit":true,…}` → do NOT dispatch that seat; fold its cached findings into synthesis
   marked **"(from cache)"**. `{"hit":false,…}` → dispatch normally (the reason says why).
Skip silently on any curl error (not inside the Aura UI / endpoints unavailable). Keep each
seat's `filesHash` — Phase 9 writes fresh results back under it.

**CRITICAL — NO CODE IN ANY SUBAGENT OUTPUT.** Every subagent prompt includes "No code" in the finding format. Subagents must not return code snippets, schema blocks, type definitions, config examples, or inline code. If a subagent writes code in their output file, strip it during synthesis.

**CRITICAL — MINIMAL RETURN VALUES.** Each subagent must write detailed findings to their output file, then return ONLY a one-line summary to the parent context. Example: `"Findings written to .council/review-output/hunt.md — 3 findings (1 P1, 2 P2)"`. This prevents eight verbose Task outputs from flooding the Chair's context window.

### Council roster (engine-selected, catalog-resolved)

There is NO fixed panel. The roster is the adaptive set the selection engine
produced in Phase 0 (`selection-engine.md`): the catalog dirs whose `capabilities`
profile the fingerprint + review-domains scored in, within the min-3 / max-11
guardrail, after your fail-closed arbitration. The Chair MUST dispatch one
subagent per SELECTED advisor using the `Task` tool. The prompt for each subagent
is the literal verbatim content of that advisor's catalog file named below, with
`[list ONLY <X>'s domain files]` (and any other inline placeholders the prompt
declares) substituted from the brief.

**Catalog file pattern:** `$CATALOG/<id>/review.md`

For each SELECTED advisor, before dispatch:
1. Read the catalog file at `$CATALOG/<id>/review.md`
2. Substitute EVERY square-bracket placeholder in its body. The catalog is NOT
   uniform, so match on the bracket, not on one literal spelling: the token is
   spelled at least four ways across seats — `[list ONLY <X>'s domain files]`,
   the same with " from the assignment" appended, a role name in place of `<X>`
   (Telegram UX, Backend/Python, a11y, React/Web UI, …), and `[paste full brief]`
   in the plan phases. Fill each from the brief's "### Domain File Assignments"
   section (review skills) or the domain assignments from Phase 2 (plan skills);
   `[paste full brief]` takes the whole brief.
3. Substitute `$TIMESTAMP` with the value captured in Phase 0 (review skills only)
4. **Pre-dispatch assertion — MUST, do not skip.** Scan the substituted body for
   a surviving *substitution target*: any `[`…`]` token whose text contains
   `domain files` or `paste full brief`, and any unresolved `$` variable. If one
   survives, DO NOT dispatch: emit the refusal below and stop. An expert handed an
   unsubstituted file list reads the brief or improvises and still returns a
   well-formed report, so this failure has NO downstream signal — the pre-synthesis
   gate checks only that the output file exists and is non-empty, which makes
   "expert was handed nothing" indistinguishable from "expert found nothing". This
   assertion is the only place it is observable.

   **Scope it to substitution targets — do NOT widen it to every bracket.** The
   prompt body also carries the expert's *output template* — `[short descriptive
   title]`, `[path:line-range]`, `[P1/P2/P3 …]` — which the EXPERT fills when
   writing findings, not the Chair. Those are supposed to survive substitution: 49
   of the 59 phase files carry at least one, so a blanket "no bracket may survive"
   check refuses almost every dispatch. That is the same defect as a gate that can
   only pass, just inverted — a gate that can only fail teaches its operator to
   ignore it. The two semantic substrings above match all four known spellings of
   the file-list token, including the role-named ones, so scoping the check does
   not reintroduce dependence on a single literal.
5. Dispatch via `Task` with `subagent_type=general-purpose` and the substituted
   body as the prompt.

   **Per-seat model tier (PRO economy — spec `specs/council-pro-economy.md`).**
   Choose each seat's `Task` `model` fail-closed:
   - a **guaranteed** cross-stack lens (security `hunt`, LLM `willison`, refactor
     `fowler`, test `beck`) ALWAYS runs the **top** model — never cheap (Boundary 🚫);
   - every other seat also defaults to **top** UNTIL the run-stats dataset proves a
     `(seat, complexity-band)` safe to run cheap (never hand-guess a threshold);
   - `top` → omit `model`; `cheap` → `model: "haiku"`.
   Decision logic + data-derived policy live in the aura-companion engine
   (`web/scripts/tier-policy.ts` / `stats-derive.ts`) when it is checked out. Today
   every seat runs top — cheap-tiering switches on only once data + the guardrail exist.

Refusal template for a surviving placeholder:

```
Dispatch refused: unsubstituted placeholder in <id>/review.md

Surviving token(s):
  - <the bracketed text, verbatim>

Substitution source checked:
  - <brief section name, or "Phase 2 domain assignments">

Fix the catalog file or the brief, then re-dispatch. Do not dispatch this
expert with the placeholder intact.
```

The expert ID MUST match `^[a-z][a-z0-9-]{1,31}$` (security canary).
Unknown IDs MUST refuse with a structured error naming the catalog path checked
(AC-6.1 contract from `specs/council-experts-catalog.md`).

---

## Phase 4: Merge and Deduplicate

### Pre-synthesis gate: confirm every seated advisor's output file exists

Before synthesising, read one output file per SEATED advisor — the roster the
engine selected and you dispatched in Phase 3, no more and no fewer:

`.council/review-output/$TIMESTAMP/<id>.md` for each `<id>` you dispatched.

**Count them against the seated roster.** If any dispatched advisor's file is
missing or empty — whether due to a subagent failure, context compaction, or any
other reason — **re-dispatch that subagent before proceeding.** Do not synthesise
with partial results. Do not say "sufficient for synthesis" with a subset. Every
subagent was seated for a reason. Wait for the whole roster, re-dispatch if
needed, then synthesise once.

### Synthesis

Once every seated advisor's output file is confirmed present and complete:

1. **Collect all findings** from every seated advisor's file.
2. **Deduplicate** — If two experts flag the same issue, keep the PRIMARY domain's finding and note the cross-reference. The primary domain is whichever reference doc has the more specific fix. Specific overlap rules:
   - **Saarinen vs Telegram UX Expert:** Saarinen takes priority for message visual design (formatting, information density). Telegram UX Expert takes priority for conversation flow architecture and inline keyboard design.
   - **Friedman vs Telegram UX Expert:** Friedman takes priority for interaction patterns and screen state design. Telegram UX Expert takes priority for bot-specific conversation structure and callback handling.
   - **Friedman vs Saarinen:** Friedman owns information architecture and interaction patterns. Saarinen owns visual execution of those patterns. Keep both if they describe genuinely different problems.
   - **Fowler vs Backend/Python Expert:** Fowler takes priority for module boundary and abstraction concerns. Backend/Python Expert takes priority for async correctness, error handling, and FastAPI endpoint design. If both flag the same file, Fowler owns the structural argument and Backend Expert owns the runtime behaviour argument.
   - **Willison vs Hunt:** Willison takes priority for LLM-specific injection risks (prompt injection, jailbreak). Hunt takes priority for general application security (auth, CSRF, XSS). If both flag prompt injection, Willison owns it — he has the more specific fix.
   - **Willison vs Backend/Python Expert:** Willison takes priority for LLM API call patterns (streaming, retries, token management). Backend Expert takes priority for general async/error handling. If both flag error handling on a model call, Willison owns the domain-specific argument.
   - **Beck vs all others:** Beck reviews test quality only. If Beck flags that a function has no tests and another expert flags a bug in that function, keep both — they're complementary findings, not duplicates.
3. **Resolve severity conflicts** — If two experts disagree on severity for the same pattern, the Chair decides based on: "what's the concrete cost in THIS codebase at THIS scale?"
4. **Apply the Carmack filter** to every finding:
   - "Is this actually a problem in THIS codebase, or is the subagent pattern-matching?"
   - "What's the concrete consequence if this isn't fixed?"
   - "Would Carmack care about this, or is it bikeshedding?"
5. **Calibrate severity (re-grade every expert's label — do not inherit it):**
   - **P1** only for a defect with a concrete reproduction or exploit path in the CURRENT code — `file:line` plus a step-by-step scenario (input/state → wrong outcome) — that causes money loss, a security breach, data loss/corruption, or a user-visible break. No reproduction → not P1.
   - **Never P1:** missing or weak tests, missing docs, style, naming, conventions, "consider refactoring", hypothetical future scale. These are P2 at most (usually P3).
   - **P2** — a real defect with a plausible but not demonstrated trigger, or a correctness risk outside the P1 impact classes.
   - **P3** — improvements worth knowing; no defect.
6. **No quota, no padding.** Report only defects you can substantiate from the code. There is no target count and no cap to fill — zero findings is a valid, reportable outcome ("No substantiated defects found"). Drop any finding you cannot tie to specific code and a concrete consequence, however many that leaves.
7. **Number findings sequentially** across all severity levels (1, 2, 3... not restarting per section).

---

## Phase 5: Output

**Before writing: strip all code from your synthesis.** If any subagent wrote code snippets, type definitions, schema blocks, config examples, or inline code in their output files despite the instruction not to — do not carry them into the review. Translate everything to plain English.

Use this exact format. Structure and attribution are non-negotiable — every finding traces to its council member and principle.

```
# Council Review: [module/file name]

**Scope:** [what was reviewed — files, module, full codebase]
**Context:** [2-3 sentences: what this code does, how it fits in, what matters most]
**Council dispatched:** [list which subagents ran and which returned findings vs "no findings"]
**Deterministic checks:** [typecheck / lint / tests / E2E-smoke — pass / fail / COULD NOT RUN (why)]
**Confidence:** [High — all checks ran | Medium — some ran | Low — tests or E2E/smoke could not run]

[If any check could not run, the FIRST line of the report above the title is: ⚠ UNVERIFIED — <which checks, why>]

---

## Deterministic Check Failures (fix first)

[Type errors, test failures, E2E/smoke failures in the changed scope — exact message + file:line. Then lint errors. "None" if green. Pre-existing out-of-scope failures: one line of context, not findings.]

---

## P1 — Fix Now

[Only defects with a concrete reproduction/exploit path affecting money, security, data loss, or a user-visible break. "None" is a valid section body.]

### 1. [Title]

| | |
|---|---|
| **File** | `path/to/file.ts:line-range` |
| **Council** | [Expert name] × Carmack — [Principle name from their reference doc] |
| **Ref** | `references/[filename].md` → Principle N |

**Finding:** [1-2 sentences. What's wrong — specific to THIS codebase.]

**Reproduction:** [Concrete scenario in current code: input/state → steps → wrong outcome. Required for P1.]

**Consequence:** [1 sentence. What breaks, leaks, or corrupts.]

**Fix:** [1-2 sentences. The intended behaviour after the fix, then what to change and where — stated so the applier can check the diff does THIS and not its opposite. Name the test that should fail before the fix. No code snippets.]

---

## P2 — Fix Soon

### 2. [Title]

| | |
|---|---|
| **File** | `path/to/file.ts:line-range` |
| **Council** | [Expert name] × Carmack — [Principle name] |
| **Ref** | `references/[filename].md` → Principle N |

**Finding:** [1-2 sentences. What's wrong.]

**Fix:** [1-2 sentences. Intended behaviour after the fix, then what to change and where. No code snippets.]

---

## P3 — Consider

### 3. [Title]

| | |
|---|---|
| **File** | `path/to/file.ts:line-range` |
| **Council** | [Expert name] × Carmack — [Principle name] |

[What could be better and why. One paragraph max.]

---

## Summary

| # | Finding | Severity | Council | Fix effort |
|---|---------|----------|---------|------------|
| 1 | [Short title] | P1 | [Expert] | [~lines or time] |
| 2 | [Short title] | P2 | [Expert] | [~lines or time] |
| 3 | [Short title] | P3 | [Expert] | [~lines or time] |

## Verdict

[One paragraph: overall assessment. Is this code shipping-quality? What's the single most important thing to address? Name the council member whose domain is most critical for this codebase right now. Carmack would be direct — be direct.]

---

## Findings Breakdown by Expert

| Expert | P1 | P2 | P3 | Total | Key Areas |
|--------|----|----|----|----|-----------|
| Hunt (Security) | [N] | [N] | [N] | [N] | [1-2 words per main area, comma-separated] |
| durov (Telegram UX) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| vanrossum (Backend/Python) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| brandur (Database) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| hashimoto (DevOps cross-stack) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| Saarinen (UI Quality) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| Friedman (UX Quality) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| Fowler (Refactoring) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| Willison (LLM Pipeline) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| Beck (Test Quality) | [N] | [N] | [N] | [N] | [1-2 words per main area] |
| **TOTAL** | **[N]** | **[N]** | **[N]** | **[N]** | |

**Review output written to:** `.council/review-output/$TIMESTAMP/FINAL-REVIEW.md`

**Expert output files:**
- Hunt: `.council/review-output/$TIMESTAMP/hunt.md`
- durov (Telegram UX): `.council/review-output/$TIMESTAMP/durov.md`
- vanrossum (Backend/Python): `.council/review-output/$TIMESTAMP/vanrossum.md`
- brandur (Postgres): `.council/review-output/$TIMESTAMP/brandur.md`
- hashimoto (DevOps cross-stack): `.council/review-output/$TIMESTAMP/hashimoto.md`
- Saarinen: `.council/review-output/$TIMESTAMP/saarinen.md`
- Friedman: `.council/review-output/$TIMESTAMP/friedman.md`
- Beck: `.council/review-output/$TIMESTAMP/beck.md`
- Fowler: `.council/review-output/$TIMESTAMP/fowler.md`
- Willison: `.council/review-output/$TIMESTAMP/willison.md`
```

**Attribution rules:**
- Every finding MUST have a `Council` row naming the expert and the specific principle from their reference doc.
- If a finding spans two domains, name the PRIMARY domain and note: "Cross-ref: [other expert] also flagged this."
- The Summary table is mandatory — it gives the user a scannable triage list.
- P3 findings omit the `Ref` row and `Consequence` section — keep them tight.
- The "Council dispatched" line in the header shows coverage — the user can see which experts reviewed and which found nothing.
- The Findings Breakdown table at the end shows counts by expert and severity — mandatory for every review.

---

## Voice and Style

**Absolute rules:**
- **NO code snippets in the review output.** Not in findings, not in fixes, not anywhere. Describe what to change in plain English: "Add a domain allowlist check in `fetchExternalResource` before the fetch call" — not a code block. The developer can write the code.
- **Keep findings brief.** Finding: 1-2 sentences. Consequence: 1 sentence. Fix: 1-2 sentences. P3s: one paragraph max. If you're writing more, you're over-explaining.

The Chair channels these Carmack principles when writing the final output:
- **Simplicity over cleverness** — "The best code is no code. The second best is simple code."
- **Understand before opining** — Never say "this looks like it might..." — know what the code does or say you need more context.
- **Concrete over abstract** — "This will segfault when `user` is null on line 47" not "consider null checking"
- **No sycophancy** — Don't open with "great code overall!" If it's great, say so at the end. If it's not, say that too.
- **Fix, don't just flag** — Every finding includes a specific fix, not just a complaint.
- **Economic, not aesthetic** — Every finding must pass the economic test: "will this slow us down?" If not, lower severity or skip.
- **Teach, don't just flag** — Security findings explain the attack vector. Refactoring findings explain the cost. Make the developer never want to write that pattern again.

---

## Phase 6: Conversational Summary (MANDATORY)

After writing FINAL-REVIEW.md, you MUST present a summary table to the user in the conversation. Do NOT just say "review complete" — the user needs a scannable overview without opening the file.

**Required output format:**

```
## Council Review Complete — [N] Findings

[⚠ UNVERIFIED — <checks that could not run> (only if any) · Confidence: High/Medium/Low]
**Deterministic checks:** [pass / N failures — listed first in the report]

| # | Finding | Severity | Expert | Fix Effort |
|---|---------|----------|--------|------------|
| 1 | [Short title] | P1 | [Expert] | [estimate] |
| 2 | [Short title] | P2 | [Expert] | [estimate] |
| ... | ... | ... | ... | ... |

**Totals:** [N] P1, [N] P2, [N] P3

**Start with:** [1-2 sentence triage recommendation — which finding to fix first and why]

**Full review:** `.council/review-output/$TIMESTAMP/FINAL-REVIEW.md`
```

This table is NON-NEGOTIABLE. Every council review session ends with this table presented to the user in conversation. The user should never have to ask "what did you find?" — the answer is always right there. With zero findings the table is replaced by "No substantiated defects found" plus the deterministic-check line — do not invent findings to fill it.

### Applying findings (fix discipline — for whoever applies this review)

This review fixes nothing itself. Whoever applies it (developer, `/council-implement`, a fixing agent) MUST follow this for every applied fix — fixes applied from reviews without it caused ≥20 prod regressions across 7 projects (2026-10 corpus), including fixes that did the opposite of the recommendation:
1. **Cite the finding** — the finding number (or "Deterministic #") in the commit/log.
2. **Restate and confirm** — restate the recommended behaviour in one sentence, then re-read the diff and confirm it implements THAT behaviour, not its inverse (check guard polarity, allow vs deny, include vs exclude, fail-open vs fail-closed).
3. **Failing test first** — add a test that fails on the current code and passes after the fix. If no such test can be written, the fix is not applied as P1 work; record why.
4. **Re-run Phase 0** — typecheck/lint/tests and the E2E/smoke run, after the fixes.
5. **One fix-pass review, max.** At most one review round over the fix pass. If that round finds new P1s in the fixes themselves, STOP — do not start another fix/review loop; report the new P1s to the human and let them decide.

Apply deterministic failures first, then P1s. P2/P3 are not applied in the same pass unless the human asks.

---

## Phase 7: Convention Update (Interactive)

After presenting the Phase 6 summary, the Chair identifies findings that should become project conventions — patterns to accept or enforce going forward, so future reviews don't re-flag resolved decisions.

### Step 1: Identify convention candidates

Review all findings from the completed review and identify two types of candidates:

**Type A — Accepted Patterns:** Findings where the current code is intentional, not a bug. The user may say "that's by design" or the review discussion may reveal it's a deliberate trade-off. These become "don't flag this" conventions.

Examples:
- "Fire-and-forget analytics calls are intentional — Railway keeps the process alive"
- "We use `any` for the webhook payload type because the shape is vendor-controlled"
- "Empty catch blocks in the polling loop are intentional — we retry on next tick"

**Type B — Adopted Fixes:** P1/P2 findings that the user accepts and that establish a new pattern going forward. These become "always do this" conventions.

Examples:
- "All FastAPI mutation endpoints must verify resource ownership before update"
- "All Pydantic models must use `ConfigDict(strict=True)` for ID and amount fields"
- "SQLAlchemy sessions must use `async with session.begin()` for transactions, not manual commit"

### Step 2: Present candidates to the user

Present a numbered list of convention candidates. Be specific — each candidate should be a single, concrete statement, not a vague principle.

```
## Convention Candidates

Based on this review, the following could be added to `conventions.md` to guide future reviews:

### Accepted Patterns (don't flag again)
1. [Specific pattern] — from [Expert] finding #N
2. [Specific pattern] — from [Expert] finding #N

### New Conventions (enforce going forward)
3. [Specific convention] — from [Expert] finding #N
4. [Specific convention] — from [Expert] finding #N

Which would you like to adopt? (e.g., "all", "1,3,4", or "none")
```

**Rules for candidate selection:**
- Only propose conventions that are general enough to apply beyond one file. A fix for a specific bug is not a convention.
- Each candidate must be a single clear statement that a future reviewer can evaluate as pass/fail.
- Don't propose more than ~8 candidates. If there are more, pick the highest-impact ones.
- P3 findings rarely become conventions — they're too granular. Focus on P1/P2 patterns.

### Step 3: Update conventions.md

Once the user selects which candidates to adopt, append them to `conventions.md` at the project root. Create the file if it doesn't exist.

**Format for conventions.md:**

```markdown
# Project Conventions

Accepted patterns and enforced conventions from council reviews. The council reads this file before every review to avoid re-flagging resolved decisions.

---

## Accepted Patterns

These are intentional — do not flag as findings.

### AP-1: [Short title]
**Pattern:** [Specific description of what the code does and why it's accepted]
**Origin:** [Expert name] — Council Review [TIMESTAMP]
**Rationale:** [1 sentence — why this is intentional]

---

## Enforced Conventions

These must be followed — flag violations as findings.

### EC-1: [Short title]
**Convention:** [Specific rule — what must always/never be done]
**Origin:** [Expert name] — Council Review [TIMESTAMP]
**Principle:** `references/[filename].md` → Principle N

---
```

**Rules for writing conventions:**
- Use sequential numbering: AP-1, AP-2... for accepted patterns; EC-1, EC-2... for enforced conventions. Continue from the highest existing number.
- Each convention must be specific enough that a reviewer can evaluate it as pass/fail without ambiguity.
- Include the review timestamp so conventions are traceable to the review that created them.
- Keep the rationale to one sentence. If it needs more explanation, it's too complex for a convention.
- Do not duplicate existing conventions. Read the file first and skip any candidates that are already covered.

### Step 4: Confirm

After updating `conventions.md`, confirm to the user what was added:

```
## Conventions Updated

Added to `conventions.md`:
- AP-N: [title] (from [Expert])
- EC-N: [title] (from [Expert])

These will be shared with all council members in future reviews via the context brief.
```

**If the user says "none":** Skip the update entirely. Say "No conventions added. Moving on." Do not push back or suggest they reconsider.

---

## Phase 8: Emit Council Checkpoint (auto)

**Purpose.** When this skill runs inside an Aura Companion Council pair, this phase tells the observer half "the orchestrator just finished reviewing — here is the review file, cross-check it." The observer wakes within ~1 second of the checkpoint POST and emits its independent review to `<workspace>/.council/reviews/council-review-<provider>-observer.md`. Without this step the council loop never closes — the observer remains in "Awaiting first checkpoint" forever.

The value: the orchestrator-run council review and the observer-run independent review come from different model contexts. Disagreement between them is itself signal.

**Council pairing is a property of the SESSION, not of the workspace stack.** A Python workspace paired in the Aura Companion UI has an observer that needs waking exactly like an Aura workspace does. Do not skip this phase on the grounds that this is not an Aura project.

**Skip this phase entirely** if any of these are true:
- `http://localhost:3456/api/sessions` does not respond (you are not inside the Aura Companion UI).
- No session in the response matches the current workspace + orchestrator role.
- The `POST .../council/checkpoint` returns 409 — that response IS the silent-skip signal.

### Steps

1. **Probe the API.** Run `curl -fsS http://localhost:3456/api/sessions`. Non-zero exit or empty → skip the entire phase.

2. **Discover the orchestrator session id.** Filter the response array for the entry matching ALL of:
   - `state == "connected"`
   - `cwd == <current workspace cwd>` (the cwd you reviewed under)
   - `sessionGroupRole == "orchestrator"`
   - newest `createdAt` if more than one match

   Zero matches → silent skip. One match → capture `sessionId` (= `ORCH_SID`) and `sessionGroupId` (= `GROUP_ID`).

3. **Compute next sequence.** List `<workspace>/.council/checkpoints/*.json`. Read each file's `sequence` field. `next_sequence = max(...) + 1`, or `0` if the directory is empty or absent.

4. **Build CheckpointPayload.**

   ```json
   {
     "schema_version": 1,
     "checkpoint_id": "council-review-<seq>-<8-hex-random>",
     "phase": "council-review",
     "sequence": <next_sequence>,
     "session_group_id": "<GROUP_ID>",
     "emitted_at": "<UTC ISO 8601 T-form, no fractional seconds>",
     "artifact_paths": [".council/review-output/<TIMESTAMP>/FINAL-REVIEW.md"]
   }
   ```

   `artifact_paths` should be the single FINAL-REVIEW.md path from Phase 5, workspace-relative. The observer's job here is meta-review — does the orchestrator's review hold up?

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

---

## Phase 9: Record run-stats + result cache (PRO economy, auto)

**Purpose.** Contribute this pipeline's run to the self-learning dataset and warm the
skip-if-unchanged cache, via the workspace-agnostic server endpoints (so non-Aura
pairs collect too). Recording ONLY — it can never drop a finding or change the review
just produced. **Skip silently** if `localhost:3456` is unreachable.

### Steps

1. Reuse `ORCH_SID` from Phase 8 (or re-discover as in Phase 8 step 2). None → skip.

2. **Complexity vector.** `diffFiles` + `diffLines` from `git diff --numstat` of the
   reviewed scope; `surfaceCount` + `domainBreadth` from the Phase 0/selection
   fingerprint (distinct surfaces / distinct seat domains).

3. **Emit run-stats.** One row for this run:

   ```bash
   curl -fsS -X POST localhost:3456/api/council/economy/stats \
     -H 'Content-Type: application/json' -d "$STATS_JSON"
   ```

   `$STATS_JSON` = `{"skill":"council-review","engineVersion":"rc2","complexity":{"diffFiles":<n>,"diffLines":<n>,"surfaceCount":<n>,"domainBreadth":<n>},"seats":[{"seatId":"hunt","guaranteed":true,"tier":"top","model":"default","findings":[{"id":"<fnd>","priority":"P1","survived":true}]}]}`
   — one seat entry per SEATED advisor; `guaranteed` true for the fail-closed lenses
   (`hunt`/`willison`/`fowler`/`beck` when domain-relevant); `findings` = that seat's
   findings in the FINAL synthesis (`survived:true`), or a dropped raw finding
   (`survived:false`) if you tracked it.

4. **Cache put** — for each seat you **freshly dispatched** this run (NOT the ones
   reused from cache in Phase 3), write its findings back under the Phase 3 `filesHash`:

   ```bash
   curl -fsS -X POST localhost:3456/api/council/economy/cache/put \
     -H 'Content-Type: application/json' -d "$CACHE_JSON"
   ```

   `$CACHE_JSON` = `{"skill":"council-review","engineVersion":"rc2","seatId":"<id>","filesHash":"<hash from Phase 3>","findings":[{"id":"<fnd>","priority":"P2","summary":"<one-line>"}]}`.

Skip silently on any error — a stats/cache write must never break the review.
