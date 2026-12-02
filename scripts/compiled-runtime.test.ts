import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { startReplayServer } from "../evals/replay.ts";

// Vercel runs emitted JavaScript. Native TypeScript tests alone cannot catch
// imports that still refer to .ts files after compilation.
it.each(["native", "vercel"])("serves assets, README, and login from emitted JavaScript (%s)", async (mode) => {
  const root = resolve(".");
  const parent = join(root, "data");
  mkdirSync(parent, { recursive: true });
  const output = mkdtempSync(join(parent, "compiled-runtime-test-"));
  let child: ChildProcess | undefined;
  const replay = await startReplayServer();
  try {
    const config = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    for (const file of ts.sys.readDirectory(join(root, "src"), [".ts"], ["**/*.test.ts"])) {
      const emitted = ts.transpileModule(readFileSync(file, "utf8"), {
        fileName: file,
        compilerOptions: { ...parsed.options, noEmit: false },
      });
      const target = join(output, relative(root, file).replace(/\.ts$/, ".js"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, emitted.outputText);
    }
    for (const file of ["public", "README.md", "package.json", "config/certs"]) {
      cpSync(join(root, file), join(output, file), { recursive: true });
    }

    const caProbe = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import { X509Certificate } from 'node:crypto';
      import { postgresConfig } from ${JSON.stringify(pathToFileURL(join(output, "src/db/postgres.js")).href)};
      const config = postgresConfig('postgresql://fixture:unused@example.test/db', {
        DATABASE_CA_FILE: 'config/certs/supabase-root-2021.crt',
      });
      assert.equal(config.ssl.rejectUnauthorized, true);
      assert.equal(new X509Certificate(config.ssl.ca).fingerprint256.replaceAll(':', '').toLowerCase(),
        '807025ad50d4ed219d2c9c7d299c004f824eb00cf7f65afef607d07b72e6cafa');
    `], { cwd: join(output, "src"), encoding: "utf8", timeout: 5_000 });
    expect(caProbe.status, caProbe.stderr).toBe(0);

    const password = randomBytes(24).toString("base64url");
    let logs = "";
    // Match the Fastify preset's entrypoint order for this project's emitted files.
    const serverFile = mode === "native" ? join(output, "src/server.js") : ["app", "index", "server"]
      .map((name) => join(output, "src", `${name}.js`)).find(existsSync);
    if (!serverFile) throw new Error("No emitted Fastify entrypoint was found");
    const args = mode === "native" ? [serverFile] : ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import { createRequire } from 'node:module';
      import { createServer } from 'node:http';
      const { default: handler } = createRequire(import.meta.url)(${JSON.stringify(serverFile)});
      assert.equal(typeof handler, 'function', 'Vercel requires a default request handler');
      const server = createServer((request, response) => {
        handler(request, response).catch(error => {
          console.error(error);
          response.statusCode = 500;
          response.end('Startup failed');
        });
      });
      server.listen(0, '127.0.0.1', () => console.log('Server listening at http://127.0.0.1:' + server.address().port));
    `];
    child = spawn(process.execPath, args, {
      cwd: output,
      env: {
        ...process.env,
        DATABASE_URL: "", DB_PATH: ":memory:", VERCEL: mode === "vercel" ? "1" : "0", NODE_ENV: "test", PORT: "0",
        // Match the Preview setting needed by CommonJS dependencies on Vercel.
        NODE_OPTIONS: "--experimental-require-module",
        SESSION_SECRET: randomBytes(32).toString("base64url"),
        SEED_ADMIN_USERNAME: "compiled-preview-admin", SEED_ADMIN_PASSWORD: password,
        ASSISTANT_TEST_STUB: "0", SLACK_TEST_STUB: "1",
        ASSISTANT_ORCHESTRATION: "langgraph",
        ANTHROPIC_BASE_URL: replay.baseURL, ANTHROPIC_AUTH_TOKEN: "compiled-fixture-only",
        LANGSMITH_TRACING: "false", LANGCHAIN_TRACING_V2: "false",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const processUnderTest = child;
    const base = await new Promise<string>((accept, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Compiled app startup timed out: ${logs}`)), 10_000);
      processUnderTest.once("error", (error) => { clearTimeout(timeout); reject(error); });
      processUnderTest.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Compiled app exited (${code}): ${logs}`));
      });
      processUnderTest.stderr!.on("data", (chunk: Buffer) => { logs += chunk.toString(); });
      processUnderTest.stdout!.on("data", (chunk: Buffer) => {
        logs += chunk.toString();
        const address = logs.match(/Server listening at http:\/\/127\.0\.0\.1:(\d+)/);
        if (address) { clearTimeout(timeout); accept(`http://127.0.0.1:${address[1]}`); }
      });
    });
    const iconPath = "/staycrew-icon-32.png";
    const paths = ["/", "/style.css", "/readme/", iconPath];
    const [pages, login] = await Promise.all([
      Promise.all(paths.map((path) => fetch(`${base}${path}`))),
      fetch(`${base}/login`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "compiled-preview-admin", password }),
      }),
    ]);
    for (const [index, response] of pages.entries()) {
      expect(response.status, paths[index]).toBe(200);
    }
    const [signIn, stylesheet, about, favicon] = pages;
    for (const page of [signIn, about]) {
      expect(await page.text()).toContain(`href="${iconPath}"`);
    }
    expect((await stylesheet.text()).length).toBeGreaterThan(0);
    expect(favicon.headers.get("content-type")).toMatch(/^image\/png\b/);
    expect(Buffer.from(await favicon.arrayBuffer())).toEqual(readFileSync(join(root, "public", basename(iconPath))));
    expect(login.status).toBe(200);
    expect(await login.json()).toMatchObject({ username: "compiled-preview-admin", role: "admin" });
    expect(login.headers.get("set-cookie")).toBeTruthy();
    const cookie = login.headers.get("set-cookie")!.split(";")[0];
    replay.begin({ message: "List properties.", calls: [{ name: "get_properties" }], reply: [], picks: [], pending: {} });
    const answer = await fetch(`${base}/api/assistant`, {
      method: "POST", headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ message: "List properties." }),
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ reply: "[]" });
    replay.verify();
    const usage = await fetch(`${base}/api/assistant/usage`, { headers: { cookie } });
    expect(await usage.json()).toMatchObject({ totalRequests: 1 });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((done) => { child!.once("exit", () => done()); child!.kill(); });
    }
    await replay.close();
    const target = resolve(output);
    if (dirname(target) !== parent || !basename(target).startsWith("compiled-runtime-test-")) {
      throw new Error("Refusing to clean up outside the compiled runtime test directory");
    }
    rmSync(target, { recursive: true, force: true });
  }
}, 20_000);
