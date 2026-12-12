import Database from "better-sqlite3";
import Fastify from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createConnection } from "../src/db/connection.ts";
import { verifyPassword } from "../src/auth/password.ts";
import { createSessionToken, readSessionCookie, verifySessionToken } from "../src/auth/session.ts";
import adminRoutes from "../src/features/preferred-property/admin-routes.ts";
import { getReviewsSummary } from "../src/features/preferred-property/reviews/index.ts";
import cleanerRoutes from "../src/features/preferred-property/routes.ts";
import { getLeaderboard, getMyStatus } from "../src/features/preferred-property/cleaners/index.ts";
import { getPropertiesList } from "../src/features/preferred-property/properties/index.ts";
import { getUsageSummary } from "../src/assistant/usage.ts";
import assistantAdminRoutes from "../src/assistant/admin-routes.ts";
import { TABLES } from "./sqlite-backup.ts";
import { verifySqliteBackup } from "./verify-sqlite-backup.ts";

/** Includes every column, including IDs, hashes, timestamps and Slack mappings. */
function rowFingerprint(db: Database.Database): string {
  const rows = TABLES.map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

export async function restoreSqliteBackup(options: {
  source: string; manifest: string; output: string;
  credential?: { username: string; password: string };
}) {
  const verified = await verifySqliteBackup(options);
  const source = resolve(options.source);
  const output = resolve(options.output);
  if (source === output || existsSync(output)) throw new Error("Restore destination already exists; choose a new filename");
  const original = new Database(source, { readonly: true, fileMustExist: true });
  let before: string;
  let expected;
  let admin: { id: number };
  let cleanerIds: number[];
  try {
    before = rowFingerprint(original);
    const adminRow = original.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() as { id: number } | undefined;
    if (!adminRow) throw new Error("Restore rehearsal requires an existing admin account");
    admin = adminRow;
    cleanerIds = (original.prepare("SELECT user_id FROM cleaners ORDER BY user_id").all() as { user_id: number }[]).map((row) => row.user_id);
    expected = {
      leaderboard: getLeaderboard(original), properties: getPropertiesList(original),
      reviews: getReviewsSummary(original), usage: getUsageSummary(original),
      statuses: cleanerIds.map((id) => getMyStatus(original, id)),
    };
  } finally { original.close(); }
  mkdirSync(dirname(output), { recursive: true });
  copyFileSync(source, output, constants.COPYFILE_EXCL);
  // Only the copy is opened with startup migrations enabled.
  const db = createConnection(output);
  const previousSecret = process.env.SESSION_SECRET;
  const sessionSecret = randomBytes(32).toString("base64url");
  process.env.SESSION_SECRET = sessionSecret;
  const app = Fastify({ logger: false });
  try {
    if (rowFingerprint(db) !== before) throw new Error("Startup migration changed restored rows");
    app.addHook("onRequest", async (request) => {
      const session = verifySessionToken(readSessionCookie(request.headers.cookie));
      if (session) request.session = session;
    });
    await app.register(adminRoutes, { db });
    await app.register(assistantAdminRoutes, { db });
    await app.register(cleanerRoutes, { db });
    await app.ready();
    const cookie = (userId: number, role: "admin" | "cleaner") =>
      `session=${encodeURIComponent(createSessionToken({ user_id: userId, role }))}`;
    const adminCookie = cookie(admin.id, "admin");
    const checks: Record<string, boolean> = {};
    const get = async (url: string, session: string, value: unknown) => {
      const response = await app.inject({ method: "GET", url, headers: { cookie: session } });
      if (response.statusCode !== 200 || JSON.stringify(response.json()) !== JSON.stringify(value)) {
        throw new Error("Restored API results differ from the verified snapshot");
      }
    };
    // inject() runs the real plugins and guards without opening a network port.
    await get("/api/leaderboard", adminCookie, expected.leaderboard); checks.leaderboard = true;
    await get("/api/properties", adminCookie, expected.properties); checks.propertyOwnership = true;
    await get("/api/reviews/summary", adminCookie, expected.reviews); checks.reviewSummary = true;
    await get("/api/assistant/usage", adminCookie, expected.usage); checks.assistantUsage = true;
    const noSession = await app.inject({ method: "GET", url: "/api/reviews/summary" });
    if (noSession.statusCode !== 401) throw new Error("Restored admin route accepted an unauthenticated request");
    checks.unauthenticatedAdminDenied = true;
    for (const [index, cleanerId] of cleanerIds.entries()) {
      const cleanerCookie = cookie(cleanerId, "cleaner");
      await get("/api/me", cleanerCookie, expected.statuses[index]);
      const denied = await app.inject({ method: "GET", url: "/api/reviews/summary", headers: { cookie: cleanerCookie } });
      if (denied.statusCode !== 403) throw new Error("Restored admin route accepted a cleaner session");
    }
    checks.cleanerStatusAndRoleBoundaries = true;
    let credentialCheck: { performed: boolean; role?: string } = { performed: false };
    if (options.credential) {
      const user = db.prepare("SELECT password_hash, role FROM users WHERE username = ?").get(options.credential.username) as
        { password_hash: string; role: string } | undefined;
      if (!user || !await verifyPassword(options.credential.password, user.password_hash)) {
        throw new Error("Known account credential did not match the restored hash");
      }
      credentialCheck = { performed: true, role: user.role };
    }
    if (rowFingerprint(db) !== before) throw new Error("Restore checks changed application rows");
    const finalVerification = await verifySqliteBackup(options);
    return {
      completedAt: new Date().toISOString(), counts: verified.counts, sourceSha256: finalVerification.sha256,
      standaloneRestore: true, allSixTablesIdentical: true, sourceUnchanged: true, cleanerProfilesChecked: cleanerIds.length,
      checks, credentialCheck,
      method: "Independent SQLite copy, startup migration, real Fastify plugins via inject(), no listening socket",
      limits: "Credential check compares the supplied password using the app's auth helper. Role checks use locally signed test sessions; no production session secret is used.",
    };
  } finally {
    try { await app.close(); } finally {
      db.close();
      if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: "string" }, manifest: { type: "string" }, output: { type: "string" },
  } });
  if (!values.source || !values.manifest || !values.output) {
    throw new Error("Usage: pnpm db:restore-check --source <snapshot.db> --manifest <manifest.json> --output <new-private-copy.db>");
  }
  const username = process.env.BACKUP_VERIFY_USERNAME;
  const password = process.env.BACKUP_VERIFY_PASSWORD;
  if ((username && !password) || (password && !username)) throw new Error("Configure both private backup verification credentials, or neither");
  console.log(JSON.stringify(await restoreSqliteBackup({
    source: values.source, manifest: values.manifest, output: values.output,
    credential: username && password ? { username, password } : undefined,
  }), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error && error.message.startsWith("Usage:") ? error.message :
      "Restore rehearsal failed. Check the verified snapshot, new output path, account credential, and application compatibility. The original snapshot was not overwritten.");
    process.exitCode = 1;
  });
}
