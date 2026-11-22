// Synthetic acceptance only. Private configuration and reports stay under data/.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PostgresDatabase } from '../src/db/postgres.ts';
import { SlackJobs } from '../src/slack/jobs.ts';
import { getProposal } from '../src/assistant/proposals.ts';
import { runTool } from '../src/assistant/tools.ts';

process.loadEnvFile('data/vercel-preview/preview.env');
const env = process.env;
assert.equal(env.ASSISTANT_TEST_STUB, '1');
assert.equal(env.SLACK_TEST_STUB, '1');
for (const key of ['SEED_ADMIN_USERNAME', 'SEED_ADMIN_PASSWORD', 'CRON_SECRET', 'SLACK_SIGNING_SECRET', 'SESSION_SECRET']) assert.ok(env[key], `Missing ${key}`);
const database = new URL(env.DATABASE_URL);
assert.equal(database.hostname, 'aws-1-ap-southeast-2.pooler.supabase.com');
assert.equal(database.username, 'staycrew_runtime.mjjpzokvfntkzamlcenk');
const local = process.argv.includes('--local-serverless');
const record = JSON.parse(readFileSync('data/vercel-preview/deployment-record.json', 'utf8').replace(/^\uFEFF/, ''));
assert.equal(record.project_id, 'prj_FgoWDlK5zt90xufs9Jwo0FNywm1C');
assert.equal(record.environment, 'preview');
assert.equal(record.production_cutover, false, 'Acceptance fixtures are forbidden after cutover');
assert.equal(record.production_snapshot_transferred, false, 'Acceptance fixtures are forbidden after production import');
let server;
let base = new URL(record.url).origin;
const cookies = new Map();
function saveCookies(response, jar) {
  for (const value of response.headers.getSetCookie()) {
    const pair = value.split(';', 1)[0], at = pair.indexOf('=');
    jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
}
const cookieHeader = jar => [...jar].map(([key, value]) => `${key}=${value}`).join('; ');
if (local) {
  env.VERCEL = '1';
  const { default: handler } = await import('../src/server.ts');
  server = createServer((req, res) => handler(req, res).catch(() => { res.statusCode = 500; res.end('Startup failed'); }));
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  base = `http://127.0.0.1:${server.address().port}`;
} else {
  try {
  let url = readFileSync('data/vercel-preview/share-url.txt', 'utf8').replace(/^\uFEFF/, '').trim();
  const suppliedOrigin = new URL(url).origin;
  if (suppliedOrigin !== base) {
    assert.equal(record.access_for_verification?.deployment_id, record.deployment_id, 'Alias must be verified against this deployment');
    assert.equal(record.access_for_verification?.origin, suppliedOrigin, 'Alias must match the verified Preview origin');
    assert.ok(Date.now() - Date.parse(record.access_for_verification.verified_at) < 15 * 60_000, 'Reverify alias mapping before acceptance');
    base = suppliedOrigin;
  }
  for (let count = 0; ; count++) {
    assert.ok(count < 6, 'Protection redirect limit');
    assert.equal(new URL(url).origin, base, 'Refusing cross-origin protection redirect');
    const response = await fetch(url, { headers: { cookie: cookieHeader(cookies) }, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
    saveCookies(response, cookies);
    await response.body?.cancel();
    if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
      url = new URL(response.headers.get('location'), url).href;
    } else { assert.equal(response.status, 200, 'Share link access'); break; }
  }
  } catch { throw new Error('Preview access failed; check the private share-link file for the recorded deployment'); }
}

const report = { at: new Date().toISOString(), origin: base, hosted: !local, passed: false, checks: [], http: [], live_ai_or_slack_calls: false };
const mark = name => report.checks.push(name);
async function request(path, { jar = cookies, method = 'GET', body, raw, headers = {}, expected = 200 } = {}) {
  const response = await fetch(new URL(path, base), {
    method, headers: { cookie: cookieHeader(jar), ...(body !== undefined || raw !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)), redirect: 'manual', signal: AbortSignal.timeout(30_000),
  });
  saveCookies(response, jar);
  const text = await response.text();
  report.http.push({ method, path, status: response.status });
  assert.ok((Array.isArray(expected) ? expected : [expected]).includes(response.status), `${method} ${path}: unexpected HTTP ${response.status}`);
  return { status: response.status, text, json: () => JSON.parse(text), headers: response.headers };
}
const db = new PostgresDatabase(env.DATABASE_URL);
const peer = new PostgresDatabase(env.DATABASE_URL);
const tables = ['users', 'cleaners', 'reviews', 'properties', 'picks', 'assistant_usage', 'pending_proposals', 'slack_jobs'];
async function fingerprint() {
  return db.transaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const hash = createHash('sha256');
    for (const table of tables) {
      const key = ['cleaners', 'pending_proposals'].includes(table) ? 'user_id' : table === 'slack_jobs' ? 'event_id' : 'id';
      hash.update(JSON.stringify((await client.query(`SELECT * FROM staycrew.${table} ORDER BY ${key}`)).rows));
    }
    return hash.digest('hex');
  });
}
const tag = `acceptance-${randomUUID()}`;
const usernames = [`${tag}-a`, `${tag}-b`];
const propertyNames = Array.from({ length: 6 }, (_, i) => `${tag}-property-${i}`);
const eventIds = [`${tag}-webhook`, `${tag}-recovery`];
const slackUser = `U${randomBytes(8).toString('hex').toUpperCase()}`;
let before, fixturesStarted = false;
try {
  await Promise.all([db.assertRuntimePrivileges(), peer.assertRuntimePrivileges()]);
  assert.equal((await db.query('SELECT count(*) AS n FROM staycrew.slack_jobs')).rows[0].n, 0, 'Acceptance requires no pre-existing Slack jobs');
  assert.equal((await db.query('SELECT count(*) AS n FROM staycrew.pending_proposals')).rows[0].n, 0, 'Acceptance requires no pre-existing proposals');
  before = await fingerprint();
  const root = await request('/'); assert.match(root.text, /id="login-form"/);
  for (const path of ['/style.css', '/readme/', '/shell.js', '/realtime.js']) await request(path);
  await request('/api/me', { expected: 401 });
  const admin = new Map(cookies);
  await request('/login', { method: 'POST', jar: admin, body: { username: env.SEED_ADMIN_USERNAME, password: env.SEED_ADMIN_PASSWORD } });
  const identities = [];
  fixturesStarted = true;
  for (const username of usernames) {
    const password = randomBytes(24).toString('base64url');
    const account = (await request('/api/cleaners', { jar: admin, method: 'POST', body: { username, password }, expected: 201 })).json();
    const jar = new Map(cookies);
    assert.equal((await request('/login', { jar, method: 'POST', body: { username, password } })).json().role, 'cleaner');
    identities.push({ id: account.user_id, jar });
  }
  const [a, b] = identities;
  await request('/api/properties', { jar: a.jar, method: 'POST', body: { name: 'forbidden', address: 'fixture' }, expected: 403 });
  await request('/api/reviews/summary', { jar: a.jar, expected: 403 });
  await request(`/api/cleaners/${a.id}/rank`, { jar: a.jar, method: 'POST', body: { rank: 'legend' }, expected: 403 });
  await request('/api/picks', { jar: admin, method: 'POST', body: { property_id: 1 }, expected: 403 });
  mark('Admin/Cleaner access boundaries');
  const properties = [];
  for (const name of propertyNames) properties.push((await request('/api/properties', { jar: admin, method: 'POST', body: { name, address: 'Synthetic acceptance' }, expected: 201 })).json());
  await request('/api/properties', { jar: admin, method: 'POST', body: { name: ` ${propertyNames[0].toUpperCase()} `, address: 'duplicate' }, expected: 409 });
  for (const person of identities) await request(`/api/cleaners/${person.id}/rank`, { jar: admin, method: 'POST', body: { rank: 'awesome' } });
  const race = await Promise.all(identities.map(person => request('/api/picks', { jar: person.jar, method: 'POST', body: { property_id: properties[0].id }, expected: [201, 409] })));
  assert.deepEqual(race.map(result => result.status).sort(), [201, 409]);
  const winner = race.findIndex(result => result.status === 201), pick = race[winner].json();
  await request(`/api/picks/${pick.id}`, { jar: identities[1 - winner].jar, method: 'DELETE', expected: 403 });
  await request(`/api/picks/${pick.id}`, { jar: identities[winner].jar, method: 'DELETE', expected: 204 });
  mark('Concurrent property exclusivity and owner-only release');
  const capacity = await Promise.all(properties.slice(0, 4).map(property => request('/api/picks', { jar: a.jar, method: 'POST', body: { property_id: property.id }, expected: [201, 400] })));
  assert.equal(capacity.filter(result => result.status === 201).length, 3);
  assert.equal(capacity.filter(result => result.status === 400).length, 1);
  const owned = capacity.find(result => result.status === 201).json();
  await request('/api/picks', { jar: b.jar, method: 'POST', body: { property_id: owned.property_id }, expected: 409 });
  await request(`/api/cleaners/${a.id}/rank`, { jar: admin, method: 'POST', body: { rank: 'normal' } });
  assert.equal((await request('/api/me', { jar: a.jar })).json().picks.length, 0);
  await request('/api/picks', { jar: a.jar, method: 'POST', body: { property_id: properties[0].id }, expected: 400 });
  await request(`/api/cleaners/${a.id}/rank`, { jar: admin, method: 'POST', body: { rank: 'legend' } });
  for (const property of properties.slice(0, 5)) await request('/api/picks', { jar: a.jar, method: 'POST', body: { property_id: property.id }, expected: 201 });
  await request(`/api/cleaners/${a.id}/rank`, { jar: admin, method: 'POST', body: { rank: 'awesome' } });
  assert.deepEqual((await request('/api/me', { jar: a.jar })).json().picks.map(value => value.slot), [1, 2, 3]);
  mark('Concurrent capacity, zero-cap denial, demotion keeps earliest slots');
  await runTool('propose_claim_property', { db, role: 'cleaner', userId: b.id }, { property_id: properties[5].id });
  const proposal = await getProposal(peer, b.id); assert.ok(proposal);
  const confirmations = await Promise.all([db, peer].map(connection => runTool('execute_pending_action', { db: connection, role: 'cleaner', userId: b.id, pendingProposalId: proposal.id })));
  assert.equal(confirmations.filter(text => text.startsWith('Claimed ')).length, 1);
  assert.equal(await getProposal(peer, b.id), undefined);
  assert.equal((await db.query('SELECT count(*) AS n FROM staycrew.picks WHERE property_id=$1', [properties[5].id])).rows[0].n, 1);
  mark('Supabase proposal consumed once across independent pools (local tool execution)');
  assert.equal((await request('/api/assistant', { jar: a.jar, method: 'POST', body: { message: 'Synthetic acceptance check' } })).json().reply, 'stubbed reply for tests');
  await request(`/api/cleaners/${a.id}/slack`, { jar: admin, method: 'POST', body: { slack_user_id: slackUser } });
  async function signed(body, valid = true) {
    const raw = JSON.stringify(body), timestamp = String(Math.floor(Date.now() / 1000));
    const signature = `v0=${createHmac('sha256', env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${raw}`).digest('hex')}`;
    return request('/api/slack/events', { method: 'POST', raw, headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': valid ? signature : 'v0=invalid' }, expected: valid ? 200 : 401 });
  }
  await signed({ type: 'url_verification', challenge: tag }, false);
  assert.equal((await signed({ type: 'url_verification', challenge: tag })).json().challenge, tag);
  const event = { type: 'event_callback', event_id: eventIds[0], event: { type: 'message', channel: env.SLACK_CHANNEL_ID, user: slackUser, text: 'Synthetic acceptance check', ts: '1700000000.1' } };
  const started = performance.now(); await signed(event);
  report.slack_ack_ms = Math.round(performance.now() - started);
  assert.ok(report.slack_ack_ms < 3000, 'Slack acknowledgement must arrive within three seconds');
  const jobState = async id => (await db.query('SELECT status,attempts,payload,response,lease_token FROM staycrew.slack_jobs WHERE event_id=$1', [id])).rows[0];
  const deadline = Date.now() + 25_000;
  let completed;
  do { completed = await jobState(eventIds[0]); if (completed?.status === 'completed') break; await new Promise(done => setTimeout(done, 250)); } while (Date.now() < deadline);
  assert.deepEqual(completed, { status: 'completed', attempts: 1, payload: null, response: null, lease_token: null });
  await signed(event);
  assert.deepEqual(await jobState(eventIds[0]), completed);
  mark('Signed webhook, fast acknowledgement, worker completion without drain, duplicate delivery');
  const jobs = new SlackJobs(db);
  await jobs.enqueue(eventIds[1], { channel: env.SLACK_CHANNEL_ID, threadTs: '1700000000.2', slackUserId: slackUser, text: 'Synthetic abandoned job' });
  const abandoned = await jobs.claim(eventIds[1]); assert.ok(abandoned);
  assert.equal(await jobs.checkpoint(abandoned, 'Synthetic checkpointed reply'), true);
  await db.query("UPDATE staycrew.slack_jobs SET available_at=clock_timestamp()-interval '1 second' WHERE event_id=$1", [eventIds[1]]);
  await request('/api/internal/slack/drain', { expected: 401 });
  await request('/api/internal/slack/drain', { headers: { authorization: 'Bearer deliberately-invalid' }, expected: 401 });
  assert.equal((await request('/api/internal/slack/drain', { headers: { authorization: `Bearer ${env.CRON_SECRET}` } })).json().processed, 1);
  assert.deepEqual(await jobState(eventIds[1]), { status: 'completed', attempts: 2, payload: null, response: null, lease_token: null });
  assert.equal(await jobs.checkpoint(abandoned, 'Stale reply'), false);
  mark('Authorized drain recovers encrypted checkpoint; stale worker refused');
  await request('/logout', { jar: a.jar, method: 'POST' });
  await request('/api/me', { jar: a.jar, expected: 401 });
  mark('Logout revokes browser session');
  report.passed = true;
} catch (error) {
  // Never include driver messages, response bodies, cookies, or config values.
  report.failure = error.code?.startsWith('ERR_ASSERT') ? error.message.split('\n')[0] : 'Acceptance failed; inspect the failing phase privately';
  process.exitCode = 1;
} finally {
  if (fixturesStarted) {
    try {
      await db.transaction(async client => {
        const ids = (await client.query('SELECT id FROM staycrew.users WHERE username=ANY($1::text[])', [usernames])).rows.map(row => row.id);
        const propertyIds = (await client.query('SELECT id FROM staycrew.properties WHERE name=ANY($1::text[])', [propertyNames])).rows.map(row => row.id);
        await client.query('DELETE FROM staycrew.slack_jobs WHERE event_id=ANY($1::text[])', [eventIds]);
        await client.query('DELETE FROM staycrew.pending_proposals WHERE user_id=ANY($1::bigint[])', [ids]);
        await client.query('DELETE FROM staycrew.picks WHERE cleaner_id=ANY($1::bigint[]) OR property_id=ANY($2::bigint[])', [ids, propertyIds]);
        for (const [table, key] of [['reviews', 'cleaner_id'], ['assistant_usage', 'user_id'], ['cleaners', 'user_id'], ['users', 'id']]) await client.query(`DELETE FROM staycrew.${table} WHERE ${key}=ANY($1::bigint[])`, [ids]);
        await client.query('DELETE FROM staycrew.properties WHERE id=ANY($1::bigint[])', [propertyIds]);
      });
      assert.equal(await fingerprint(), before, 'Pre-existing rows changed during acceptance');
      report.existing_rows_preserved = true;
      report.fixtures_cleaned = true;
    } catch { report.passed = false; report.cleanup_failure = 'Fixture cleanup or existing-row fingerprint failed'; process.exitCode = 1; }
  }
  await Promise.all([db.close(), peer.close()]);
  if (server) {
    await new Promise(done => server.close(done));
    const app = await import('../src/db/index.ts'); await app.db.close();
  }
  writeFileSync(`data/vercel-preview/${local ? 'local' : 'hosted'}-acceptance.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
