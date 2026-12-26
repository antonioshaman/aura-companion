import { isDirectLocalRequest } from "../auth-manager.js";
import { originalRequest } from "../middleware/body-limit.js";
import { prepareTest } from "../local-test-run.js";
import { priorKnowledge, sessionKnowledge } from "../local-memory.js";
import { resolveLayerFlagsFromEnv } from "../layer-flags.js";
import { sharedEvidence, executeStage, lessonApproval, parsePipeline, type Pipeline } from "../local-pipeline.js";
import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { isAbsolute, join, resolve } from "node:path";
import type { Hono } from "hono";
import { COMPANION_HOME } from "../paths.js";
import { isOriginAllowed } from "../middleware/origin-allowlist.js";
import { LocalHistory } from "../local-history.js";
import { LocalOllama, LocalModelError } from "../local-ollama.js";
import { IgnoreRulesUnavailable, prepareTool, tools, validateWorkspace } from "../local-tools.js";
import { localReviewers, reviewLocalTurn } from "../local-council.js";
import { isQwen, type LocalReviewer } from "../local-types.js";
import type { Chat, LocalEvent, Proposal } from "../local-types.js";

class LocalFailure extends Error {}
const disabled = "Local AI is off. The installation owner must enable a private workspace.";
const MAX_CHAT = 512 * 1024;
type Decision = {
  pipeline?: Pipeline;
  reviewer?: LocalReviewer;
  proposal: Proposal;
  expires: number;
  execute: (signal: AbortSignal) => Promise<string>;
};

// Operator configuration only. No DNS, credentials, query, cloud URL, or
// browser-provided destination. An SSH tunnel can use a loopback port.
export function localDestination(raw: string): string {
  const url = new URL(raw);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") throw new Error();
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  const host = url.hostname;
  const [a, b] = host.split(".").map(Number);
  const local = host === "127.0.0.1" || host === "[::1]";
  const privateIP = isIP(host) === 4 && (a === 10 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127));
  if (!(local && ["http:", "https:"].includes(url.protocol)) &&
      !(privateIP && url.protocol === "https:")) throw new Error();
  return url.origin;
}

function safeError(error: unknown) {
  return error instanceof LocalFailure || error instanceof LocalModelError || error instanceof IgnoreRulesUnavailable
    ? error.message : "Local operation failed. Check Ollama, the project path and file permissions.";
}

function required(value: unknown, limit = 256): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value.includes("\0")) {
    throw new LocalFailure("Missing or invalid local request fields.");
  }
  return value;
}

function size(chat: Chat) { return Buffer.byteLength(JSON.stringify(chat)); }

export function registerLocalRoutes(api: Hono, env: NodeJS.ProcessEnv = process.env, directory = COMPANION_HOME,
  council = { available: localReviewers, review: reviewLocalTurn }) {
  const root = env.COMPANION_LOCAL_ROOT ?? "";
  const managed = env.COMPANION_AUTH_ENABLED === "1" ||
    (!!env.COMPANION_AUTH_SECRET?.trim() && env.COMPANION_AUTH_ENABLED !== "0");
  let client: LocalOllama | undefined;
  if (env.COMPANION_LOCAL_AI === "1" && !managed && isAbsolute(root)) {
    try {
      client = new LocalOllama(localDestination(env.COMPANION_OLLAMA_URL ?? "http://127.0.0.1:11434"), env.COMPANION_OLLAMA_TUNNEL === "1");
    } catch { /* Invalid settings must not prevent existing providers from booting. */ }
  }

  // Local AI follows the single operator auth boundary of self-hosted Aura.
  // Never register it as a third CLI discriminator (unknown types fall through).
  api.get("/local/status", c => {
    c.header("Cache-Control", "private, no-store");
    return c.json({ enabled: !!client, reviewers: client ? council.available(env) : [] });
  });
  api.use("/local/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    if (!client) return c.json({error: disabled}, 403);
    const origin = c.req.header("origin");
    if (origin && !isOriginAllowed({origin, localhost: true, requestHost: c.req.header("host")})) {
      return c.json({error:"Origin refused"}, 403);
    }
    return next();
  });
  if (!client) return;
  const ollama = client;
  async function workspace(path: string) {
    try { return await validateWorkspace(root, path); }
    catch {
      throw new LocalFailure("Project unavailable. Choose the allowed workspace or an existing subfolder. Home folders and symlinks are not supported.");
    }
  }
  const { flags, warnings } = resolveLayerFlagsFromEnv(env);
  const sessionMemory = flags.knowledge && !warnings.length && env.COMPANION_LOCAL_MEMORY !== "0";
  const testCommands = env.COMPANION_LOCAL_TESTS === "1" && process.platform !== "win32";
  function direct(request: Request, server: unknown) {
    const peer = (server as { requestIP?: (r:Request)=>{address:string}|null } | undefined)?.requestIP?.(originalRequest(request));
    return isDirectLocalRequest(peer?.address, request.headers);
  }
  const councilPipeline = flags.council && !warnings.length;
  // Namespacing keeps destinations independent. A deleted subdirectory
  // must not strand its history or permanently exhaust the chat quota.
  const scope = createHash("sha256").update(JSON.stringify([resolve(root), ollama.host])).digest("hex");
  const history = new LocalHistory(join(directory, "local-ai", scope));
  const pending = new Map<string, Decision>();
  let busy = false;

  api.get("/local/inventory", async c => {
    try {
      const workspace = await validateWorkspace(root, root);
      const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(15000)]);
      return c.json({ ...await ollama.inventory(signal), root: workspace, sessionMemory, resumeLocal:true, testCommands:testCommands && direct(c.req.raw,c.env), councilPipeline, reviewers: council.available(env) });
    } catch (error) {
      return c.json({ error: safeError(error) }, 503);
    }
  });
  api.get("/local/history", async c => {
    try { return c.json(await history.read()); }
    catch { return c.json({error:"Local history unavailable."}, 503); }
  });

  // Checkpoints are written with each message. Closing also revokes outstanding
  // grants and seals the last revision. Never let a stale tab finalize a newer turn.
  api.post("/local/finish", async c => {
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")) return c.body(null,403);
    const data = await c.req.json().catch(() => null);
    if (!data || typeof data.id !== "string" || typeof data.revision !== "string") return c.body(null,400);
    if (busy) return c.body(null,409);
    busy = true;
    try {
      const chats = await history.read();
      const session = chats.find(item => item.id === data.id);
      if (!session || session.revision !== data.revision) return c.body(null,409);
      pending.delete(session.id);
      if (sessionMemory && session.closedRevision !== session.revision) {
        session.closedRevision = session.revision;
        session.memory = sessionKnowledge(session);
        await history.write(chats);
      }
      return c.body(null,204);
    } finally { busy = false; }
  });

  async function run(body: Record<string, unknown>, signal: AbortSignal, emit: (e: LocalEvent) => void) {
    await validateWorkspace(root, root);
    signal.throwIfAborted();
    if (body.op === "benchmark") {
      const model = required(body.model), digest = required(body.digest);
      const stop = ollama.monitor(model, digest, signal, emit);
      try {
        const speed = await ollama.benchmark(model, digest, signal);
        emit({type:"done", speed});
      } finally { stop(); }
      return;
    }
    if (body.op === "pull" || body.op === "remove") {
      const model = required(body.model);
      if (body.op === "pull") await ollama.pull(model, signal, emit);
      else {
        pending.clear();
        await ollama.remove(model, signal, required(body.digest));
      }
      emit({type:"done"});
      return;
    }
    const all = await history.read();
    const existing = body.id === undefined ? undefined : all.find(chat => chat.id === body.id);
    if (!existing && (body.id !== undefined || body.op !== "send")) throw new LocalFailure("Local chat unavailable.");
    if (!existing && all.length >= 50) throw new LocalFailure("Remove a saved local conversation first.");
    const chat: Chat = existing ?? {
      id: randomUUID(), cwd: await workspace(required(body.cwd, 4096)),
      model: required(body.model), digest: required(body.digest), host: ollama.host, messages: [],
    };
    const others = all.filter(item => item.id !== chat.id);
    const save = () => {
      if (sessionMemory) chat.memory = sessionKnowledge(chat);
      delete chat.closedRevision;
      chat.revision = randomUUID();
      return history.write([chat, ...others]);
    };
    signal.throwIfAborted();
    if (body.op === "forget") {
      pending.delete(chat.id);
      await history.write(others);
      emit({type:"done"});
      return;
    }
    if (chat.host !== ollama.host || await workspace(chat.cwd) !== resolve(chat.cwd)) {
      throw new LocalFailure("Workspace changed.");
    }
    let reviewer: LocalReviewer | undefined;
    let pipeline: Pipeline | undefined;
    if (body.op !== "send" && body.pipeline !== undefined) throw new LocalFailure("Invalid Council request.");
    if (body.op === "decision") {
      const action = pending.get(chat.id);
      if (!action || action.expires <= Date.now() || action.proposal.id !== body.proposalId ||
          typeof body.approve !== "boolean") throw new LocalFailure("Approval expired or already used.");
      reviewer = action.reviewer;
      pipeline = action.pipeline;
      pending.delete(chat.id);
      const result: Chat["messages"][number] = { sharedCheckpoint: pipeline && body.approve ? reviewer : undefined, role:"tool" as const, toolName:action.proposal.name, content:"Declined." };
      const request = chat.messages.at(-1);
      if (pipeline && reviewer && body.approve && request?.call) request.sharedCheckpoint = reviewer;
      chat.messages.push(result);
      let actionFailed = false;
      if (body.approve) {
        if (action.proposal.name === "test") emit({type:"progress",status:"Running tests on the Aura host…"});
        result.content = "Action interrupted. Check the workspace before retrying.";
        await save();
        try {
          signal.throwIfAborted();
          result.content = await action.execute(signal);
        } catch { actionFailed = true; result.content = "Action failed or target changed. Check the workspace."; }
      }
      if (size(chat) > MAX_CHAT) result.content = "Output omitted. Conversation limit reached.";
      await save();
      if (action.proposal.name === "test" || (pipeline && (!body.approve || actionFailed))) {
        emit({type:"done", chat});
        return;
      }
      // Each accepted write is a checkpoint. Only the approved change and shared
      // excerpts go to the observer. Pause further actions if review is lost.
      if (pipeline?.stage === "council-implement" && reviewer &&
          ["create_file","replace_text"].includes(action.proposal.name)) {
        emit({type:"progress",status:"Council · " + reviewer + " checking approved change…"});
        try {
          signal.throwIfAborted();
          if (!council.available(env).includes(reviewer)) throw new Error();
          const text = await council.review(reviewer, "Check the approved change against the plan. " +
            sharedEvidence(chat.messages, reviewer), action.proposal.details, signal);
          result.review = {reviewer,text};
          if (size(chat) > MAX_CHAT - 2048) throw new Error();
        } catch {
          result.review = {reviewer,failed:true,text:"Change saved. Review unavailable. Implementation paused."};
        }
        await save();
        if (result.review.failed) { emit({type:"done",chat}); return; }
      }
      // Never repeat the side effect, even if the follow-up fails or is stopped.
      if (size(chat) > MAX_CHAT - 2048) {
        emit({type:"done", chat});
        return;
      }
    } else {
      if (existing && (!chat.revision || body.revision !== chat.revision)) {
        throw new LocalFailure("History changed. Refresh Local AI before sending.");
      }
      if (body.model !== chat.model || body.digest !== chat.digest || await workspace(required(body.cwd, 4096)) !== chat.cwd) {
        throw new LocalFailure("The model or project changed. Start a new conversation.");
      }
      const text = required(body.text, 32000);
      if (/^\/test(?:\s|$)/.test(text.trim())) {
        if (body.mode !== "agent" || body.reviewer !== undefined || body.shareWithReviewer !== undefined)
          throw new LocalFailure("Use Agent with owner-enabled local tests. Test commands cannot be sent for external review.");
        const command = text.trim().slice(5).trim();
        const test = await prepareTest(root,chat.cwd,command);
        const proposal = {id:randomUUID(), name:"test", details:test.details};
        chat.messages.push({role:"user", content:text, stage:"test"},
          {role:"assistant", content:"", stage:"test", call:{name:"test",args:{command}}});
        if (size(chat) > MAX_CHAT - 8192) throw new LocalFailure("Conversation full. Start a new chat.");
        await save();
        pending.set(chat.id,{proposal,execute:test.execute,expires:Date.now()+300000});
        emit({type:"done", chat, proposal});
        return;
      }
      if (body.pipeline !== undefined) {
        if (!councilPipeline || !isQwen(chat.model) || (body.pipeline !== "full" && body.pipeline !== "hybrid"))
          throw new LocalFailure("Council pipeline requires an enabled Qwen workspace.");
        pipeline = parsePipeline(text, body.mode === "agent", flags.knowledge);
        if (body.pipeline === "full" && (body.reviewer !== undefined || body.shareWithReviewer !== undefined))
          throw new LocalFailure("Full Local does not use external reviewers.");
        if (body.pipeline === "hybrid" && body.reviewer !== "codex" && body.reviewer !== "claude")
          throw new LocalFailure("Choose a Hybrid reviewer.");
        if (pipeline.localOnly && body.shareWithReviewer !== undefined)
          throw new LocalFailure("Knowledge commands are local only.");
      }
      if (!pipeline?.localOnly && (body.reviewer !== undefined || body.shareWithReviewer !== undefined)) {
        if (body.shareWithReviewer !== true || !isQwen(chat.model) ||
            (body.reviewer !== "claude" && body.reviewer !== "codex") ||
            !council.available(env).includes(body.reviewer)) {
          throw new LocalFailure("Council requires a Qwen model, an available reviewer and explicit sharing consent.");
        }
        reviewer = body.reviewer;
      }
      const last = chat.messages.at(-1);
      const previous = chat.messages.at(-2);
      if (last?.interrupted && previous?.role === "user" && previous.content === text) {
        chat.messages.splice(-2);
      }
      chat.messages.push({role:"user", content:text, ...(pipeline && reviewer ? {sharedCheckpoint:reviewer} : {})});
      if (size(chat) > MAX_CHAT - 8192) throw new LocalFailure("Conversation full. Start a new chat.");
      pending.delete(chat.id);
    }
    const allowTools = body.op === "send" && body.mode === "agent";
    const answer: Chat["messages"][number] = {role:"assistant" as const, content:"", interrupted:true};
    // A restart or refresh can leave a proposal without a decision. Drop
    // both halves of that turn so old instructions cannot appear pending.
    const unavailable = (i: number) => {
      const item = chat.messages[i];
      return item?.interrupted || (item?.call && chat.messages[i+1]?.role !== "tool");
    };
    const context = chat.messages.filter((m, i) =>
      // Manual shell turns belong to the operator, never to the model.
      m.stage !== "test" && m.toolName !== "test" && !unavailable(i) && !(m.role === "user" && unavailable(i+1)));
    if (pipeline) answer.stage = pipeline.stage;
    if (pipeline && reviewer) answer.sharedCheckpoint = reviewer;
    chat.messages.push(answer);
    await save();
    let proposal: Proposal | undefined;
    try {
      let remaining = MAX_CHAT - size(chat) - 1024;
      const stream = (event: LocalEvent) => {
        if (event.type === "progress") { emit(event); return; }
        if (event.type !== "delta") return;
        remaining -= Buffer.byteLength(JSON.stringify(event.text)) - 2;
        if (remaining < 0) throw new LocalFailure("Conversation limit reached.");
        answer.content += event.text;
        emit(event);
      };
      const stop = pipeline ? () => {} : ollama.monitor(chat.model, chat.digest, signal, emit);
      const reply = await (pipeline
        ? executeStage(pipeline, chat, context, ollama, signal, stream, allowTools,
            pipeline.stage === "prime" && sessionMemory ? priorKnowledge(others,chat,pipeline.query) : "")
        : ollama.chat(chat.model, chat.digest, context, allowTools ? tools : [], signal, stream)).finally(stop);
      signal.throwIfAborted();
      if (reply.call) {
        const action = pipeline?.stage === "learn" && reply.call.name === "learn"
          ? lessonApproval(chat.cwd, pipeline.query)
          : await prepareTool(chat.cwd, reply.call, root);
        if (pipeline) pipeline.steps++;
        signal.throwIfAborted();
        proposal = {id:randomUUID(), name:reply.call.name, details:action.details};
        pending.set(chat.id, {proposal, reviewer, pipeline, execute:action.execute, expires:Date.now()+300000});
        delete answer.sharedCheckpoint;
        answer.call = reply.call;
        if (size(chat) > MAX_CHAT - 2048) {
          delete answer.call;
          throw new LocalFailure("Conversation full. Start a new chat.");
        }
      }
      answer.interrupted = false;
      await save();
      // Commit the local answer before contacting a reviewer. No retries,
      // provider fallback or model-generated text can grant a review.
      if (reviewer && !proposal && !signal.aborted) {
        const question = pipeline
          ? "Review this /" + pipeline.stage + " checkpoint against the request and supplied evidence. No direct repository access.\n" +
            pipeline.query + "\n" + sharedEvidence(context, reviewer)
          : context.slice().reverse().find(m => m.role === "user")?.content;
        emit({type:"progress",status:"Council · " + reviewer + " reviewing…"});
        try {
          if (!question || !council.available(env).includes(reviewer)) throw new Error();
          const text = await council.review(reviewer,question,answer.content,signal);
          answer.review = {reviewer,text};
          if (size(chat) > MAX_CHAT) throw new Error();
        } catch {
          answer.review = {reviewer,failed:true,text:"Review unavailable. Check CLI sign-in, version, network and response size. Local answer saved."};
        }
        await save();
      }
      emit({type:"done", chat, proposal, speed:reply.speed});
    } catch (error) {
      pending.delete(chat.id);
      answer.interrupted = true;
      await save();
      emit({type:"error", error:safeError(error), chat});
    }
  }

  api.post("/local/run", async c => {
    if (!/^application\/json(?:;|$)/i.test(c.req.header("content-type") ?? "")) return c.json({error:"JSON required."},415);
    const body = await c.req.json().catch(() => null);
    if (!body || !["benchmark","send","pull","remove","decision","forget"].includes(body.op)) return c.json({error:"Invalid operation."},400);
    if (body.host !== ollama.host) return c.json({error:"Model host changed. Refresh Local AI."},409);
    const test = body.op === "decision" && pending.get(body.id)?.proposal.name === "test";
    if (test || (body.op === "send" && typeof body.text === "string" && /^\/test(?:\s|$)/.test(body.text.trim()))) {
      const host = c.req.header("host") ?? "";
      const origin = c.req.header("origin");
      if (!testCommands || !direct(c.req.raw,c.env) || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host) ||
          (origin !== "http://" + host && origin !== "https://" + host))
        return c.json({error:"Test commands require the local Aura browser origin."},403);
      if (test && body.approve === true && body.confirmTest !== true)
        return c.json({error:"Confirm the exact shell command first."},400);
    }
    if (busy) return c.json({error:"Local AI is busy. Retry shortly."},409);
    busy = true;
    const controller = new AbortController();
    const longStage = test || body.pipeline || (body.op === "decision" && pending.get(body.id)?.pipeline);
    const signal = AbortSignal.any([controller.signal, c.req.raw.signal,
      AbortSignal.timeout(body.op === "pull" ? 24 * 3600000 : longStage ? 2 * 3600000 : 600000)]);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(output) {
        const emit = (event: LocalEvent) => {
          if (controller.signal.aborted) return;
          const bytes = encoder.encode(JSON.stringify(event) + "\n");
          if ((output.desiredSize ?? 0) < 0) { controller.abort(); output.error(new Error("Slow consumer")); return; }
          output.enqueue(bytes);
        };
        void run(body, signal, emit)
          .catch(error => emit({type:"error", error:safeError(error)}))
          .finally(() => {
            busy = false;
            if (!controller.signal.aborted) output.close();
          });
      },
      cancel() { controller.abort(); },
    }, new ByteLengthQueuingStrategy({highWaterMark: 1024 * 1024}));
    return new Response(stream, {headers:{
      "Content-Type":"application/x-ndjson", "Cache-Control":"private, no-store", "X-Accel-Buffering":"no",
    }});
  });
}
