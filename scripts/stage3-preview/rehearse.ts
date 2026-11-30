import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import ts from "typescript";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { createCleanerAccount } from "../../src/auth/accounts.ts";
import { assertPreviewEnvironment, PREVIEW_PROJECT } from "./runtime.ts";

const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
type Variant = { mode: string; passed: boolean; httpChecks: number; usageRows: number; restored: boolean;
  actor: { userId: number; username: string };
  crash?: { eventId: string; terminatedPid: number; recoveryPid: number; exitSignal: string | null;
    leaseWaitMs: number; earlyProcessed: number; modelCallsBeforeExit: number; modelCallsOnRecovery: number; recovered: boolean } };

async function main() {
  const { values } = parseArgs({ options: { package: { type: "string" }, seed: { type: "string" }, crash: { type: "boolean", default: false } } });
  assert(values.package && values.seed, "Specify the prepared package and private seed directory");
  const source = resolve(values.package), seed = resolve(values.seed);
  const manifest = JSON.parse(readFileSync(`${source}.json`, "utf8"));
  for (const file of manifest.packaged as { path: string; sha256: string }[]) {
    assert.equal(createHash("sha256").update(readFileSync(join(source, file.path))).digest("hex"), file.sha256, "Prepared package changed");
  }
  const env = parseEnv(readFileSync(join(seed, "preview.env"), "utf8"));
  assertPreviewEnvironment(env);
  assert.equal(env.ASSISTANT_TELEMETRY, "0", "Local rehearsal must not export Cloud telemetry");
  assert(!(values.crash && manifest.exporterFaults), "Run termination and exporter-fault rehearsals separately");
  if (manifest.exporterFaults) {
    assert(readFileSync(join(source, "src/assistant/cloud-telemetry.ts"), "utf8").includes("PreviewFaultExporter"));
    Object.assign(env, { ASSISTANT_TELEMETRY: "1", LANGFUSE_BASE_URL: "https://jp.cloud.langfuse.com",
      LANGFUSE_PUBLIC_KEY: "pk-lf-synthetic", LANGFUSE_SECRET_KEY: "sk-lf-synthetic" });
  }
  const loginData = JSON.parse(readFileSync(join(seed, "logins.json"), "utf8"));
  assert.equal(loginData.project, PREVIEW_PROJECT);
  const alice = loginData.accounts.find((account: { username: string }) => account.username === "alice");
  assert.equal(alice.id, 2);
  const directory = resolve(`data/stage3-preview/rehearsal-${randomUUID()}`);
  const compiled = join(directory, "compiled");
  mkdirSync(compiled, { recursive: true });
  const config = ts.readConfigFile(join(source, "tsconfig.json"), ts.sys.readFile);
  if (config.error) throw new Error("Cannot read Preview compiler settings");
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, source);
  for (const file of readdirSync(source, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts"))) {
    const target = join(compiled, file.replace(/\.ts$/, ".js"));
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, ts.transpileModule(readFileSync(join(source, file), "utf8"), {
      fileName: join(source, file), compilerOptions: { ...parsed.options, noEmit: false },
    }).outputText);
  }
  for (const path of ["public", "README.md", "package.json", "config/certs"]) cpSync(join(source, path), join(compiled, path), { recursive: true });
  if (values.crash) {
    // shortcut: termination is local; Vercel runtime acceptance needs a separate reviewed deployment.
    const instrumented = `import { db } from "../db/index.ts";
      import { createPreviewReplySender } from "../../scripts/stage3-preview/slack.ts";
      import { assertPreviewEnvironment } from "../../scripts/stage3-preview/runtime.ts";
      const send = createPreviewReplySender(db);
      export async function postThreadReply(channel: string, threadTs: string, text: string): Promise<void> {
        if (threadTs === process.env.STAGE3_CRASH_THREAD) {
          assertPreviewEnvironment(process.env);
          if (!process.send) throw new Error("Crash rehearsal requires its private IPC channel");
          process.send({ type: "stage3-delivery-checkpoint" });
          await new Promise<void>(() => {});
        }
        await send(channel, threadTs, text);
      }`;
    writeFileSync(join(compiled, "src/slack/client.js"), ts.transpileModule(instrumented, {
      fileName: join(source, "src/slack/client.ts"), compilerOptions: { ...parsed.options, noEmit: false },
    }).outputText);
  }
  const db = new PostgresDatabase(env.DATABASE_URL!, { ...env, VERCEL: "0" });
  const report = { project: PREVIEW_PROJECT, directory, startedAt: new Date().toISOString(), passed: false,
    hostedVercel: false, compiledApplication: true, database: "isolated-hosted-preview", paidApiCalls: 0, realSlackCalls: 0,
    cloudTelemetry: false, exporterFaults: manifest.exporterFaults === true,
    localForcedTermination: values.crash, compiledSenderOverride: values.crash, variants: [] as Variant[] };
  let child: ChildProcess | undefined;
  try {
    await db.assertRuntimePrivileges();
    for (const mode of values.crash ? ["langgraph"] : ["legacy", "langgraph"]) {
      assert.equal((await db.query("select count(*)::int as n from staycrew.users")).rows[0].n, 4);
      assert.equal((await db.query("select count(*)::int as n from staycrew.doc_chunks where fictional and property_id is null")).rows[0].n, 31);
      assert.equal((await db.query("select count(*)::int as n from staycrew.picks where property_id=4")).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from staycrew.pending_proposals")).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage")).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from staycrew.slack_jobs")).rows[0].n, 0);
      const eventId = `stage3-rehearsal-${randomUUID()}`;
      const retryEventId = `stage3-delivery-retry-${randomUUID()}`;
      const username = `alice_rehearsal_${randomUUID().slice(0, 8)}`, password = randomBytes(24).toString("base64url");
      const slackUserId = `USTAGE3${randomUUID().replaceAll("-", "")}`;
      const actor = await db.transaction(async client => {
        const created = await createCleanerAccount(db, { username, password });
        assert.equal((await client.query("update staycrew.cleaners set rank='legend',slack_user_id=$2 where user_id=$1", [created.user_id, slackUserId])).rowCount, 1);
        return created;
      });
      const result: Variant = { mode, passed: false, httpChecks: 0, usageRows: 0, restored: false,
        actor: { userId: actor.user_id, username } };
      report.variants.push(result);
      const serverCode = `import { createRequire } from 'node:module'; import { createServer } from 'node:http';
        if (${values.crash}) {
          const originalFetch = globalThis.fetch;
          globalThis.fetch = (input, init) => {
            const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
            if (target) { const url = new URL(target);
              if (url.hostname === '127.0.0.1' && url.pathname === '/v1/messages') process.send({type:'stage3-model-request'}); }
            return originalFetch(input, init);
          };
        }
        const {default:handler}=createRequire(import.meta.url)(${JSON.stringify(join(compiled, "src/server.js"))});
        const server=createServer((req,res)=>{handler(req,res).catch(()=>{res.statusCode=500;res.end('Preview request failed');});});
        server.listen(0,'127.0.0.1',()=>console.log('PREVIEW_LOCAL_PORT='+server.address().port));`;
      const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        !/^(?:ANTHROPIC_|SLACK_|LANGFUSE_|LANGSMITH_|LANGCHAIN_|OTEL_|SEED_ADMIN_|DATABASE_|IMPORT_DATABASE_|RAG_DATABASE_|SESSION_SECRET$|CRON_SECRET$|ASSISTANT_)/.test(key)));
      let logs = "";
      let modelCalls = 0;
      const launch = (crash: boolean) => {
        const started = spawn(process.execPath, ["--input-type=module", "-e", serverCode], { cwd: compiled, windowsHide: true,
          env: { ...childEnv, ...env, ASSISTANT_ORCHESTRATION: mode, RAG_MODEL_CACHE: resolve("data/models"),
            STAGE3_CRASH_THREAD: crash ? retryEventId : "" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
        started.on("message", (message) => { if ((message as { type?: string }).type === "stage3-model-request") modelCalls++; });
        child = started;
        return started;
      };
      let active = launch(values.crash);
      const listen = (process: ChildProcess) => new Promise<string>((accept, reject) => {
        const timer = setTimeout(() => reject(new Error("Compiled Preview startup timed out")), 10_000);
        process.once("error", () => { clearTimeout(timer); reject(new Error("Compiled Preview could not start")); });
        process.once("exit", () => { clearTimeout(timer); reject(new Error("Compiled Preview exited")); });
        let startupText = "";
        process.stderr!.on("data", (chunk: Buffer) => { logs += chunk.toString(); });
        process.stdout!.on("data", (chunk: Buffer) => {
          logs += chunk.toString(); startupText += chunk.toString(); const port = startupText.match(/PREVIEW_LOCAL_PORT=(\d+)/);
          if (port) { clearTimeout(timer); accept(`http://127.0.0.1:${port[1]}`); }
        });
      });
      try {
        let base = await listen(active);
        let cookie = "";
        const request = async (path: string, method = "GET", body?: unknown, expected = 200, headers: Record<string, string> = {}) => {
          const response = await fetch(base + path, { method, redirect: "manual", signal: AbortSignal.timeout(30_000),
            headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
            body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
          result.httpChecks++; assert.equal(response.status, expected, `Unexpected status for ${method} ${path}`);
          return response;
        };
        await request("/");
        await request("/api/me", "GET", undefined, 401);
        await request("/api/assistant", "POST", { message: "Claim Unit 4 for me." }, 401);
        const login = await request("/login", "POST", { username, password });
        cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
        assert(cookie, "Login did not establish a session");
        await request("/api/properties", "POST", { name: "Forbidden", address: "Synthetic" }, 403);
        await request("/api/assistant", "POST", { message: "" }, 400);
        const chat = async (message: string) => (await request("/api/assistant", "POST", { message })).json() as Promise<{ reply: string; sources?: { source: string; fictional: boolean; chunk_text: string }[] }>;
        const slack = async (id: string, text: string) => {
          const timestamp = String(Math.floor(Date.now() / 1000));
          const payload = JSON.stringify({ type: "event_callback", event_id: id, event: { type: "message", channel: env.SLACK_CHANNEL_ID,
            user: slackUserId, text, ts: id } });
          const signature = "v0=" + createHmac("sha256", env.SLACK_SIGNING_SECRET!).update(`v0:${timestamp}:${payload}`).digest("hex");
          await request("/api/slack/events", "POST", payload, 200, { "x-slack-request-timestamp": timestamp, "x-slack-signature": signature });
        };
        assert.match((await chat("What is my username, rank, score and how many slots do I have left?")).reply, /alice/);
        assert.match((await chat("Claim Unit 4 for me.")).reply, /Unit 4/);
        assert.equal((await db.query("select count(*)::int as n from staycrew.picks where property_id=4")).rows[0].n, 0);
        assert.equal((await db.query("select count(*)::int as n from staycrew.pending_proposals where user_id=$1", [actor.user_id])).rows[0].n, 1);
        const checkpoint = values.crash ? new Promise<void>((accept, reject) => {
          const timer = setTimeout(() => reject(new Error("Delivery checkpoint was not reached")), 20_000);
          active.on("message", (message) => {
            if ((message as { type?: string }).type === "stage3-delivery-checkpoint") { clearTimeout(timer); accept(); }
          });
        }) : undefined;
        await Promise.all([slack(retryEventId, "Yes, confirm that claim."), ...(checkpoint ? [checkpoint] : [])]);
        const retryDeadline = Date.now() + 20_000;
        type RetryCheckpoint = { status: string; attempts: number; response: string | null; available_at: string };
        let failed: RetryCheckpoint | undefined;
        const checkpointedFailure = () => failed?.status === (values.crash ? "processing" : "pending") && failed.attempts === 1 && failed.response !== null;
        do {
          failed = (await db.query<RetryCheckpoint>("select status,attempts,response,available_at from staycrew.slack_jobs where event_id=$1", [retryEventId])).rows[0];
          assert(Date.now() < retryDeadline, "Synthetic send did not reach its retry checkpoint");
          if (!checkpointedFailure()) await pause();
        } while (!checkpointedFailure());
        assert(failed);
        assert.equal(failed.attempts, 1); assert(failed.response);
        assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage where user_id=$1", [actor.user_id])).rows[0].n, 3);
        const recoveryHeaders = { authorization: `Bearer ${env.CRON_SECRET}` };
        if (values.crash) {
          assert.equal(modelCalls, 6);
          const terminatedPid = active.pid!;
          const exited = new Promise<NodeJS.Signals | null>((done) => active.once("exit", (_code, signal) => done(signal)));
          assert(active.kill("SIGKILL"), "Failed to terminate the owned rehearsal process");
          const exitSignal = await exited;
          assert.equal(exitSignal, "SIGKILL");
          const persisted = (await db.query<RetryCheckpoint>("select status,attempts,response,available_at from staycrew.slack_jobs where event_id=$1", [retryEventId])).rows[0];
          assert.equal(persisted.status, "processing"); assert.equal(persisted.response, failed.response);
          assert.equal((await db.query("select cleaner_id from staycrew.picks where property_id=4")).rows[0].cleaner_id, actor.user_id);
          modelCalls = 0; active = launch(false); base = await listen(active);
          assert.notEqual(active.pid, terminatedPid);
          const early = await (await request("/api/internal/slack/drain", "GET", undefined, 200, recoveryHeaders)).json() as { processed: number };
          assert.equal(early.processed, 0);
          const leaseWaitMs = new Date(persisted.available_at).getTime() - Date.now() + 100;
          assert(leaseWaitMs > 0 && leaseWaitMs <= 181_000);
          result.crash = { eventId: retryEventId, terminatedPid, recoveryPid: active.pid!, exitSignal, leaseWaitMs,
            earlyProcessed: 0, modelCallsBeforeExit: 6, modelCallsOnRecovery: 0, recovered: false };
          writeFileSync(join(directory, "progress.json"), JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
          console.log(JSON.stringify({ phase: "process-terminated-reply-preserved", directory, leaseWaitMs }));
          await new Promise((done) => setTimeout(done, leaseWaitMs));
        }
        await request("/api/internal/slack/drain", "GET", undefined, 401);
        // Disposable fixture only: hosted acceptance separately waits the real backoff.
        if (!values.crash) await db.query("update staycrew.slack_jobs set available_at=clock_timestamp() where event_id=$1", [retryEventId]);
        const recovered = await (await request("/api/internal/slack/drain", "GET", undefined, 200,
          recoveryHeaders)).json() as { processed: number };
        assert.equal(recovered.processed, 1);
        const completed = (await db.query("select status,attempts,payload,response from staycrew.slack_jobs where event_id=$1", [retryEventId])).rows[0];
        assert.deepEqual(completed, { status: "completed", attempts: 2, payload: null, response: null });
        assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage where user_id=$1", [actor.user_id])).rows[0].n, 3);
        if (result.crash) { assert.equal(modelCalls, 0); result.crash.modelCallsOnRecovery = modelCalls; result.crash.recovered = true; }
        assert.equal((await db.query("select cleaner_id from staycrew.picks where property_id=4")).rows[0].cleaner_id, actor.user_id);
        assert.equal((await db.query("select count(*)::int as n from staycrew.pending_proposals")).rows[0].n, 0);
        const sop = await chat("Who can arrange the return of a guest wallet?");
        assert.match(sop.reply, /Only the Admin/); assert(!sop.reply.includes("From:"));
        assert(sop.sources?.length === 1); assert.equal(sop.sources[0].source, "Lost and Found SOP");
        assert(sop.sources[0].fictional && sop.sources[0].chunk_text.includes("Only the Admin may arrange the return"));
        assert.match((await chat("Is Unit 4 cleaned and ready for the next guest?")).reply, /can't/);
        await slack(eventId, "What is my username, rank, score and how many slots do I have left?");
        const deadline = Date.now() + 20_000;
        while ((await db.query("select status from staycrew.slack_jobs where event_id=$1", [eventId])).rows[0]?.status !== "completed") {
          assert(Date.now() < deadline, "Synthetic Slack worker did not finish"); await pause();
        }
        result.usageRows = Number((await db.query("select count(*) as n from staycrew.assistant_usage where user_id=$1", [actor.user_id])).rows[0].n);
        assert.equal(result.usageRows, 6);
        if (manifest.exporterFaults) {
          assert(logs.includes('"stage3ExporterFault":"rejected"'), "Exporter rejection was not exercised");
          assert(logs.includes('"stage3ExporterFault":"timeout"'), "Exporter timeout was not exercised");
        }
        result.passed = true;
      } finally {
        const exited = new Promise<void>((done) => { if (active.exitCode !== null || active.signalCode !== null) done(); else active.once("exit", () => done()); });
        active.kill(); await exited; child = undefined;
        writeFileSync(join(directory, `${mode}.log`), logs, { flag: "wx", mode: 0o600 });
        // Only this run's freshly created actor and exact event IDs are cleanup targets.
        await db.transaction(async (client) => {
          assert.equal((await client.query("select username from staycrew.users where id=$1", [actor.user_id])).rows[0]?.username, username);
          await client.query("delete from staycrew.slack_jobs where event_id=any($1::text[]) and actor_key=$2", [[eventId,retryEventId],slackUserId]);
          await client.query("delete from staycrew.pending_proposals where user_id=$1", [actor.user_id]);
          await client.query("delete from staycrew.picks where cleaner_id=$1", [actor.user_id]);
          await client.query("delete from staycrew.assistant_usage where user_id=$1", [actor.user_id]);
          await client.query("delete from staycrew.cleaners where user_id=$1", [actor.user_id]);
          assert.equal((await client.query("delete from staycrew.users where id=$1 and username=$2", [actor.user_id,username])).rowCount, 1);
        });
        assert.equal((await db.query("select count(*)::int as n from staycrew.users")).rows[0].n, 4);
        assert.equal((await db.query("select count(*)::int as n from staycrew.picks")).rows[0].n, 2);
        assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage")).rows[0].n, 0);
        assert.equal((await db.query("select count(*)::int as n from staycrew.pending_proposals")).rows[0].n, 0);
        assert.equal((await db.query("select count(*)::int as n from staycrew.slack_jobs")).rows[0].n, 0);
        result.restored = true;
      }
    }
    report.passed = report.variants.every((variant) => variant.passed && variant.restored);
  } finally {
    child?.kill(); await db.close();
    writeFileSync(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  }
  console.log(JSON.stringify(report));
}

main().catch(() => { console.error("Compiled Preview rehearsal failed; inspect the private report/logs. No deployment or paid fallback occurred."); process.exitCode = 1; });
