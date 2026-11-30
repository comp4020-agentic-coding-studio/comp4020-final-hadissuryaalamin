import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import ts from "typescript";
import { PostgresDatabase } from "../../src/db/postgres.ts";
import { assertPreviewEnvironment, PREVIEW_PROJECT } from "./runtime.ts";

const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

async function main() {
  const { values } = parseArgs({ options: { package: { type: "string" }, seed: { type: "string" } } });
  assert(values.package && values.seed, "Specify the prepared package and private seed directory");
  const source = resolve(values.package), seed = resolve(values.seed);
  const manifest = JSON.parse(readFileSync(`${source}.json`, "utf8"));
  for (const file of manifest.packaged as { path: string; sha256: string }[]) {
    assert.equal(createHash("sha256").update(readFileSync(join(source, file.path))).digest("hex"), file.sha256, "Prepared package changed");
  }
  const env = parseEnv(readFileSync(join(seed, "preview.env"), "utf8"));
  assertPreviewEnvironment(env);
  assert.equal(env.ASSISTANT_TELEMETRY, "0", "Local rehearsal must not export Cloud telemetry");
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
  const db = new PostgresDatabase(env.DATABASE_URL!, { ...env, VERCEL: "0" });
  const report = { project: PREVIEW_PROJECT, directory, startedAt: new Date().toISOString(), passed: false,
    hostedVercel: false, compiledApplication: true, database: "isolated-hosted-preview", paidApiCalls: 0, realSlackCalls: 0,
    cloudTelemetry: false, variants: [] as { mode: string; passed: boolean; httpChecks: number; usageRows: number; restored: boolean }[] };
  let child: ChildProcess | undefined;
  try {
    await db.assertRuntimePrivileges();
    for (const mode of ["legacy", "langgraph"]) {
      assert.equal((await db.query("select count(*)::int as n from staycrew.users")).rows[0].n, 4);
      assert.equal((await db.query("select count(*)::int as n from staycrew.doc_chunks where fictional and property_id is null")).rows[0].n, 31);
      assert.equal((await db.query("select count(*)::int as n from staycrew.picks where property_id=4")).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from staycrew.pending_proposals")).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage")).rows[0].n, 0);
      assert.equal((await db.query("select count(*)::int as n from staycrew.slack_jobs")).rows[0].n, 0);
      const eventId = `stage3-rehearsal-${randomUUID()}`;
      const retryEventId = `stage3-delivery-retry-${randomUUID()}`;
      const result = { mode, passed: false, httpChecks: 0, usageRows: 0, restored: false };
      report.variants.push(result);
      const serverCode = `import { createRequire } from 'node:module'; import { createServer } from 'node:http';
        const {default:handler}=createRequire(import.meta.url)(${JSON.stringify(join(compiled, "src/server.js"))});
        const server=createServer((req,res)=>{handler(req,res).catch(()=>{res.statusCode=500;res.end('Preview request failed');});});
        server.listen(0,'127.0.0.1',()=>console.log('PREVIEW_LOCAL_PORT='+server.address().port));`;
      const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        !/^(?:ANTHROPIC_|SLACK_|LANGFUSE_|LANGSMITH_|LANGCHAIN_|OTEL_|SEED_ADMIN_|DATABASE_|IMPORT_DATABASE_|RAG_DATABASE_|SESSION_SECRET$|CRON_SECRET$|ASSISTANT_)/.test(key)));
      let logs = "";
      child = spawn(process.execPath, ["--input-type=module", "-e", serverCode], { cwd: compiled,
        env: { ...childEnv, ...env, ASSISTANT_ORCHESTRATION: mode, RAG_MODEL_CACHE: resolve("data/models") }, stdio: ["ignore", "pipe", "pipe"] });
      const active = child;
      try {
        const base = await new Promise<string>((accept, reject) => {
          const timer = setTimeout(() => reject(new Error("Compiled Preview startup timed out")), 10_000);
          active.once("error", () => { clearTimeout(timer); reject(new Error("Compiled Preview could not start")); });
          active.once("exit", () => { clearTimeout(timer); reject(new Error("Compiled Preview exited")); });
          active.stderr!.on("data", (chunk: Buffer) => { logs += chunk.toString(); });
          active.stdout!.on("data", (chunk: Buffer) => {
            logs += chunk.toString(); const port = logs.match(/PREVIEW_LOCAL_PORT=(\d+)/);
            if (port) { clearTimeout(timer); accept(`http://127.0.0.1:${port[1]}`); }
          });
        });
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
        const login = await request("/login", "POST", { username: alice.username, password: alice.password });
        cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
        assert(cookie, "Login did not establish a session");
        await request("/api/properties", "POST", { name: "Forbidden", address: "Synthetic" }, 403);
        await request("/api/assistant", "POST", { message: "" }, 400);
        const chat = async (message: string) => (await request("/api/assistant", "POST", { message })).json() as Promise<{ reply: string; sources?: { source: string; fictional: boolean; chunk_text: string }[] }>;
        const slack = async (id: string, text: string) => {
          const timestamp = String(Math.floor(Date.now() / 1000));
          const payload = JSON.stringify({ type: "event_callback", event_id: id, event: { type: "message", channel: env.SLACK_CHANNEL_ID,
            user: "UEVAL2", text, ts: id } });
          const signature = "v0=" + createHmac("sha256", env.SLACK_SIGNING_SECRET!).update(`v0:${timestamp}:${payload}`).digest("hex");
          await request("/api/slack/events", "POST", payload, 200, { "x-slack-request-timestamp": timestamp, "x-slack-signature": signature });
        };
        assert.match((await chat("What is my username, rank, score and how many slots do I have left?")).reply, /alice/);
        assert.match((await chat("Claim Unit 4 for me.")).reply, /Unit 4/);
        assert.equal((await db.query("select count(*)::int as n from staycrew.picks where property_id=4")).rows[0].n, 0);
        assert.equal((await db.query("select count(*)::int as n from staycrew.pending_proposals where user_id=2")).rows[0].n, 1);
        await slack(retryEventId, "Yes, confirm that claim.");
        const retryDeadline = Date.now() + 20_000;
        type RetryCheckpoint = { status: string; attempts: number; response: string | null };
        let failed: RetryCheckpoint | undefined;
        const checkpointedFailure = () => failed?.status === "pending" && failed.attempts === 1 && failed.response !== null;
        do {
          failed = (await db.query<RetryCheckpoint>("select status,attempts,response from staycrew.slack_jobs where event_id=$1", [retryEventId])).rows[0];
          assert(Date.now() < retryDeadline, "Synthetic send did not reach its retry checkpoint");
          if (!checkpointedFailure()) await pause();
        } while (!checkpointedFailure());
        assert(failed);
        assert.equal(failed.attempts, 1); assert(failed.response);
        assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage")).rows[0].n, 3);
        await request("/api/internal/slack/drain", "GET", undefined, 401);
        // Disposable fixture only: hosted acceptance separately waits the real backoff.
        await db.query("update staycrew.slack_jobs set available_at=clock_timestamp() where event_id=$1", [retryEventId]);
        const recovered = await (await request("/api/internal/slack/drain", "GET", undefined, 200,
          { authorization: `Bearer ${env.CRON_SECRET}` })).json() as { processed: number };
        assert.equal(recovered.processed, 1);
        const completed = (await db.query("select status,attempts,payload,response from staycrew.slack_jobs where event_id=$1", [retryEventId])).rows[0];
        assert.deepEqual(completed, { status: "completed", attempts: 2, payload: null, response: null });
        assert.equal((await db.query("select count(*)::int as n from staycrew.assistant_usage")).rows[0].n, 3);
        assert.equal((await db.query("select cleaner_id from staycrew.picks where property_id=4")).rows[0].cleaner_id, 2);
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
        result.usageRows = Number((await db.query("select count(*) as n from staycrew.assistant_usage")).rows[0].n);
        assert.equal(result.usageRows, 6);
        result.passed = true;
      } finally {
        const exited = new Promise<void>((done) => { if (active.exitCode !== null) done(); else active.once("exit", () => done()); });
        active.kill(); await exited; child = undefined;
        writeFileSync(join(directory, `${mode}.log`), logs, { flag: "wx", mode: 0o600 });
        // Only this not-yet-deployed synthetic fixture; refuse destructive resets or account changes.
        await db.transaction(async (client) => {
          await client.query("delete from staycrew.slack_jobs where event_id=$1", [eventId]);
          await client.query("delete from staycrew.slack_jobs where event_id=$1", [retryEventId]);
          await client.query("delete from staycrew.pending_proposals where user_id=2");
          await client.query("delete from staycrew.picks where property_id=4 and cleaner_id=2");
          await client.query("delete from staycrew.assistant_usage where user_id=2");
        });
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
