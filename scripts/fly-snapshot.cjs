// Run on the verified Fly machine via: fly ssh console --command "node -"
// stdin carries this script; CLI flags select the source and snapshot paths.
// This is self-contained because the deployed v1 image has no backup tooling.
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const { createReadStream, closeSync, existsSync, mkdirSync, openSync, realpathSync, statSync, unlinkSync, writeFileSync } = require('node:fs');
const { basename, dirname, join, resolve } = require('node:path');
const { parseArgs } = require('node:util');

async function main() {
  const { values } = parseArgs({ options: {
    source: { type: 'string' }, output: { type: 'string' }, 'app-root': { type: 'string', default: '/app' },
  } });
  if (!values.source || !values.output) throw new Error('Specify --source and --output');
  const source = realpathSync(resolve(values.source));
  const output = resolve(values.output);
  const manifestPath = output + '.manifest.json';
  if (existsSync(output) || existsSync(manifestPath)) throw new Error('Snapshot destination already exists');
  mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
  const appRequire = createRequire(join(realpathSync(values['app-root']), 'package.json'));
  const Database = appRequire('better-sqlite3');
  const startedAt = new Date().toISOString();
  const sourceBytes = statSync(source).size;
  const sourceWalBytes = existsSync(source + '-wal') ? statSync(source + '-wal').size : 0;
  const db = new Database(source, { readonly: true, fileMustExist: true });
  let reserved = false;
  let manifestCreated = false;
  try {
    closeSync(openSync(output, 'wx', 0o600));
    reserved = true;
    await db.backup(output);
    const snapshot = new Database(output, { readonly: true, fileMustExist: true });
    let counts;
    let sqliteVersion;
    try {
      const integrity = snapshot.pragma('integrity_check');
      if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw new Error('Snapshot integrity check failed');
      if (snapshot.pragma('foreign_key_check').length > 0) throw new Error('Snapshot foreign-key check failed');
      const tables = ['users', 'cleaners', 'reviews', 'properties', 'picks', 'assistant_usage'];
      counts = Object.fromEntries(tables.map(table => [table,
        snapshot.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count,
      ]));
      sqliteVersion = snapshot.prepare('SELECT sqlite_version() AS version').get().version;
    } finally { snapshot.close(); }
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(output)) hash.update(chunk);
    const manifest = {
      version: 1, startedAt, completedAt: new Date().toISOString(),
      source: {
        app: process.env.FLY_APP_NAME || null, machine: process.env.FLY_MACHINE_ID || null,
        path: source, bytesBeforeBackup: sourceBytes, walBytesBeforeBackup: sourceWalBytes,
      },
      backup: { filename: basename(output), bytes: statSync(output).size, sha256: hash.digest('hex') },
      counts, integrity: 'ok', foreignKeys: 'ok', sqliteVersion, node: process.version,
      method: 'better-sqlite3 online backup; read-only source; committed WAL included',
    };
    const descriptor = openSync(manifestPath, 'wx', 0o600);
    manifestCreated = true;
    try { writeFileSync(descriptor, JSON.stringify(manifest, null, 2) + '\n'); } finally { closeSync(descriptor); }
    console.log('STAYCREW_SNAPSHOT ' + JSON.stringify({ output, manifestPath, manifest }));
  } catch (error) {
    if (manifestCreated) unlinkSync(manifestPath);
    if (reserved) unlinkSync(output);
    throw error;
  } finally { db.close(); }
}

main().catch(() => {
  console.error('Snapshot failed; verify paths, database integrity, and the six required tables. Source data was not changed.');
  process.exitCode = 1;
});
