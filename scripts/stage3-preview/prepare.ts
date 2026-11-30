import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { pathToFileURL } from "node:url";

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** Source-only package; never invokes Vercel or copies private data/configuration. */
export function preparePreviewPackage(options: { exporterFaults?: boolean } = {}) {
  const directory = resolve(`data/stage3-preview/packages/${randomUUID()}`);
  const paths = ["README.md", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json",
    "config/certs/supabase-root-2021.crt", "scripts/prepare.ts", "evals/golden.ts", "evals/fixtures.ts", "evals/stage3/v1.ts",
    "scripts/stage3-preview/model.ts", "scripts/stage3-preview/runtime.ts", "scripts/stage3-preview/slack.ts",
    ...(options.exporterFaults ? ["scripts/stage3-preview/exporter-fault.ts"] : []),
    ...readdirSync("src", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts")).map((file) => `src/${file.replaceAll("\\", "/")}`),
    ...readdirSync("public", { recursive: true, encoding: "utf8", withFileTypes: true }).filter((file) => file.isFile()).map((file) =>
      `${file.parentPath.replaceAll("\\", "/")}/${file.name}`)].sort();
  const secrets: string[] = [];
  for (const file of ["data/stage3-preview-db/runtime.env", "data/stage3-cloud/langfuse.env"]) {
    if (existsSync(file)) for (const [key, value] of Object.entries(parseEnv(readFileSync(file, "utf8")))) {
      if (/PASSWORD|SECRET|PUBLIC_KEY/.test(key) && value && value.length > 8) secrets.push(value);
    }
  }
  const files = paths.map((path) => ({ path, bytes: readFileSync(path) }));
  for (const file of files) if (secrets.some((secret) => file.bytes.includes(Buffer.from(secret)))) throw new Error("Private value in Preview package source");
  mkdirSync(directory, { recursive: true });
  for (const file of files) {
    const target = file.path === "src/server.ts" ? "src/application.ts" : file.path;
    mkdirSync(dirname(join(directory, target)), { recursive: true });
    writeFileSync(join(directory, target), file.bytes, { flag: "wx" });
  }
  // The Fastify preset selects entrypoints by a direct framework import.
  writeFileSync(join(directory, "src/server.ts"), 'import "fastify";\nimport { createPreviewHandler } from "../scripts/stage3-preview/runtime.ts";\nasync function loadApplication() { return await import("./application.ts"); }\nexport default createPreviewHandler(loadApplication);\n', { flag: "wx" });
  const expiresAt = options.exporterFaults ? new Date(Date.now() + 10 * 60_000).toISOString() : undefined;
  if (options.exporterFaults) {
    const providerPath = join(directory, "src/assistant/cloud-telemetry.ts");
    const provider = readFileSync(providerPath, "utf8");
    const originalImport = 'import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";';
    if (!provider.includes(originalImport)) throw new Error("Unexpected exporter import; no deployment was attempted");
    writeFileSync(providerPath, provider.replace(originalImport,
      'import { PreviewFaultExporter as OTLPTraceExporter } from "../../scripts/stage3-preview/exporter-fault.ts";'));
    writeFileSync(join(directory, "src/server.ts"), `import "fastify";
      import type { IncomingMessage, ServerResponse } from "node:http";
      import { createPreviewHandler } from "../scripts/stage3-preview/runtime.ts";
      import { startFaultCollector } from "../scripts/stage3-preview/exporter-fault.ts";
      async function loadApplication() { await startFaultCollector(); return await import("./application.ts"); }
      const handler = createPreviewHandler(loadApplication);
      export default async function(request: IncomingMessage, response: ServerResponse) {
        if (Date.now() > Date.parse(${JSON.stringify(expiresAt)})) { response.statusCode=503; response.end("Synthetic acceptance expired."); return; }
        await handler(request,response);
      }\n`);
  }
  // Replace only the packaged sender; the normal Slack client stays unchanged.
  writeFileSync(join(directory, "src/slack/client.ts"), 'import { db } from "../db/index.ts";\nimport { createPreviewReplySender } from "../../scripts/stage3-preview/slack.ts";\nexport const postThreadReply = createPreviewReplySender(db);\n');
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));
  config.git = { deploymentEnabled: false };
  writeFileSync(join(directory, "vercel.json"), JSON.stringify(config, null, 2) + "\n", { flag: "wx" });
  writeFileSync(join(directory, ".vercelignore"), "node_modules/\n.env*\ndata/\n*.log\n", { flag: "wx" });
  const packaged = [...paths.filter((path) => path !== "src/server.ts"), "src/application.ts", "src/server.ts", "vercel.json", ".vercelignore"].sort();
  const manifest = { directory, generatedAt: new Date().toISOString(),
    sourceCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    workingTreeDirty: execFileSync("git", ["status", "--porcelain"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== "",
    source: files.map((file) => ({ path: file.path, sha256: sha(file.bytes) })),
    packaged: packaged.map((path) => ({ path, bytes: readFileSync(join(directory, path)).length, sha256: sha(readFileSync(join(directory, path))) })),
    synthetic: true, paidApiCalls: 0, secretsIncluded: false, deployed: false, exporterFaults: options.exporterFaults === true, expiresAt };
  // Keep packaging/provenance metadata outside the deployable source tree.
  const manifestPath = `${directory}.json`;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { directory, manifestPath, files: manifest.packaged.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { const { values } = parseArgs({ options: { "exporter-faults": { type: "boolean", default: false } } });
    console.log(JSON.stringify(preparePreviewPackage({ exporterFaults: values["exporter-faults"] }))); }
  catch { console.error("Preview source preparation failed; no deployment was attempted."); process.exitCode = 1; }
}
