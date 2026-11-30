# Vercel preview setup

This is the historical Preview setup and verification record. Production is
now operational; see the [final cutover](../migrations/production-cutover-2026-11-23.md).
The old Preview role was disabled before data import. Keep it blocked and
provision an isolated Preview database before future hosted development.

Updated on 23 November 2026. The owner approved the Vercel connection,
confirmed **Hobby**, and explicitly approved the transfer of the restricted
Supabase credential and preview application secrets to this Vercel project.
The replacement Preview is **READY** and the owner confirmed the login page
appears. Vercel runtime logs verify HTTP 200 for the root page and stylesheet,
and the expected HTTP 401 for unauthenticated `/api/me`. The owner has also
successfully signed in as Preview Admin: login, the home page, and authenticated
property/leaderboard reads return HTTP 200. Deployed property creation and Cleaner
claims are also confirmed in audit logs. Broader workflow acceptance remains
pending; no production cutover has been performed. A subsequent
[hosted acceptance run](../migrations/hosted-acceptance-2026-11-23.md) passed 55 HTTP
requests, adding role boundaries, claim races, capacity/demotion, signed Slack
processing, and manual job recovery with stubs. The owner-created temporary
share link for that run was revoked and the login redirect verified.

The owner also confirmed signing in with the newly created Cleaner account.
Vercel's login audit records role `cleaner` and outcome `ok`. The owner then
confirmed the claim test; audit logs show successful Admin property creation and
two successful Cleaner claims into slots 1 and 2. After the owner refreshed,
Cleaner profile/property reads returned HTTP 200, and a read-only Supabase query
confirmed both original claims remain in slots 1 and 2. A later read-only query
confirmed that one original property is now unclaimed while the other retains
its original slot, verifying release persistence. No further manual claim tests
are required to proceed with deployment preparation. Rank changes and deployed
capacity/exclusivity checks remain separate acceptance items.

| Field | Target |
|---|---|
| Workspace | `hadisssurya-1225` (`team_3COfsZEoibqKxh8yhZILpLas`) |
| Project | `staycrew-v2` (`prj_FgoWDlK5zt90xufs9Jwo0FNywm1C`) |
| Dashboard | [staycrew-v2](https://vercel.com/hadisssurya-1225/staycrew-v2) |
| Environment | Preview only |
| Deployment | `dpl_2VrCsofD9Xio2Vq8Yb6UVbhRLsK7`, target `staging` (Preview), `READY` |
| Preview URL | [StayCrewV2 preview](https://staycrew-v2-q0109dpol-hadisssurya-1225.vercel.app) |
| Framework and runtime | Existing Fastify app, Node.js `24.x`, Fluid Compute |
| Function region and duration | Sydney (`syd1`), 300 seconds |
| Protection | Vercel Authentication enabled by the project default |
| Source | Manual deployment above; native Git integration connected to `hadissuryaalamin/StayCrewV2` on 23 November 2026 |

## Prepared files and checks

`vercel.json` selects the native Fastify preset, Sydney, and Fluid Compute.
The project settings select the 300-second duration. `package.json` pins the
Node.js major to 24. Node File Trace confirms the emitted application includes
`public/`, `README.md`, and the public Supabase root CA; deployed HTTP file access
still needs verification. No frontend
framework, application account model, or database schema was changed.

The verified public CA is `config/certs/supabase-root-2021.crt`. Its SHA-256
fingerprint is
`807025ad50d4ed219d2c9c7d299c004f824eb00cf7f65afef607d07b72e6cafa`.
This certificate is public trust material, not a private key or credential.

The local `.vercel/project.json` links the exact project and workspace IDs and
is Git-ignored. `data/vercel-preview/source-manifest.json` records the 54 files
prepared for deployment. The source package excludes private env files, backups,
local databases, node_modules, account configuration, and test fixtures. Known
runtime and preview secrets were checked against every packaged source file.

Typechecking, all 299 unit tests, all 35 isolated PostgreSQL integration tests,
and all 19 running-server HTTP/WebSocket contracts passed. The PostgreSQL suite
also passed the 28-message replay. The Vercel build then passed with pnpm 11.9.0
and TypeScript 6.0.3, producing one Lambda in `syd1`. The deployed login page
and stylesheet now return HTTP 200. Admin login and authenticated dashboard reads
are verified; deployed write workflows remain pending.

## Startup failure and regression check

The owner opened the original READY build
(`dpl_Cqpin6xCuZKRAid5p3rMqvg1Zz7s`) and received HTTP 500
`FUNCTION_INVOCATION_FAILED`. Its runtime logs show `ERR_MODULE_NOT_FOUND`:
emitted `src/server.js` imported `src/db/index.ts`, which was absent from the
compiled runtime. Build success alone did not exercise application startup.

`tsconfig.json` now enables `rewriteRelativeImportExtensions`, so emitted
JavaScript imports use `.js` while native Node.js can continue running the
original `.ts` sources. See the [TypeScript option documentation](https://www.typescriptlang.org/tsconfig/rewriteRelativeImportExtensions.html).

`scripts/compiled-runtime.test.ts` compiles application sources using the actual
project compiler options and starts the emitted JavaScript in a temporary
directory with an in-memory SQLite database and synthetic credentials. It checks
the root page, stylesheet, README, and Admin login/session cookie. The test failed
with the same missing `.ts` module before the setting changed and passes with the
fix. This verifies compiled startup locally; hosted PostgreSQL startup and the
deployed asset bundle still require an authenticated HTTP check.

The owner then approved a temporary 23-hour sharing link for
`dpl_F75EoVT71MFg14NCuNBSDRUjYWKr`. Direct HTTP checks reached the application
and exposed a second startup failure: `@fastify/static` uses CommonJS
`require('content-disposition')`, but its dependency is ESM and Vercel disables
that interoperability by default. Disabling the same Node feature locally
reproduced `ERR_REQUIRE_ESM`.

Preview now has the documented public setting
`NODE_OPTIONS=--experimental-require-module`; the compiled-runtime test uses the
same option. This follows [Vercel's Node.js configuration guidance](https://vercel.com/docs/functions/runtimes/node-js/advanced-node-configuration#experimental-nodejs-require-of-es-module)
and keeps the existing dependency versions. The replacement Preview above
includes both fixes. Its build is READY in `staging`, region `syd1`.

The owner then opened `dpl_6TyYjZhfPc4qRcC9goCA4dsHfqw1` and still received
HTTP 500. Logs now show `ENOENT` for
`config/certs/supabase-root-2021.crt`, after the earlier module failures were
resolved. The source upload contained the certificate, but its configurable
runtime path did not let the bundler trace it into the function.

`postgresConfig` now resolves that bundled certificate through a static
module-relative URL. Other configured CA paths retain their existing behavior,
and certificate verification remains enabled. The compiled-runtime test checks
the configured CA from a different working directory and verifies its X.509
fingerprint. It failed before this fix and now passes. Node File Trace 1.11.11
also confirms the emitted application includes the public CA, README, root HTML,
and CSS. The aggregate trace result is saved privately in
`data/vercel-preview/file-trace.json`. See [Vercel's file bundling guide](https://vercel.com/kb/guide/how-can-i-use-files-in-serverless-functions).

After the CA fix, typechecking, all 298 unit tests, all 35 PostgreSQL integration
tests, all 19 running-server contracts, and the 28-message replay passed again.
These local and packaging checks do not replace a deployed HTTP/login check.
The latest Preview in the table above includes the CA fix and reached READY in
`staging`, region `syd1`.

The CA-fix build then progressed past certificate loading but failed with
`Invalid export found in module /var/task/src/server.js`. The entrypoint only
exported `buildApp` and started a standalone server after asynchronous database
bootstrap; Vercel had no default request handler to invoke at module load.

`src/server.ts` now exports an async HTTP handler that awaits shared privilege
checks, Admin seeding, and Fastify readiness before forwarding each request to
Fastify. Concurrent first requests share initialization; a failed initialization
can be retried. Standalone mode still listens normally when `VERCEL` is not `1`.
The regression check now imports the emitted module using `require(ESM)` with
`VERCEL=1`, validates its callable default export, and concurrently requests
assets and login. This failed before the entrypoint fix and passes afterward,
alongside the existing standalone-mode case.

The same handler was also tested on a loopback HTTP server against the real
restricted Supabase Preview database: all 21 checks passed, including assets,
README, Admin/Cleaner login, refused unauthorized requests, session logout, and
Cleaner fixture cleanup. This created the configured synthetic Preview Admin;
that account remains for Preview login. Results are in the ignored
`data/vercel-preview/local-serverless-supabase.json`. These checks exercise the
actual database from a local server; they do not verify the protected Vercel URL.

The owner subsequently opened the latest handler-fix Preview and explicitly
confirmed that the StayCrew login page appears. Runtime logs corroborate HTTP 200
for `/` and `/style.css`, and HTTP 401 for `/api/me` without an app session.
The startup failure is resolved. The browser also requested an unconfigured
favicon, which returns 404; that does not block login. Hosted login through the
dashboard was subsequently confirmed by the owner. Runtime logs show successful
Admin login and HTTP 200 for `/login`, `/home.html`, `/shell.js`, `/realtime.js`,
`/api/properties`, and `/api/leaderboard`. Repeated 10-second polling reads
succeeded across multiple function instances. This verifies basic Admin login,
session use, and dashboard reads; deployed Cleaner and write workflows remain
pending. The Preview Admin credentials are saved in
ignored `data/vercel-preview/login.txt` for the owner, without database or service
credentials. Neither this file nor the private env file is deployed.

## Approved Preview environment

Preview values were generated privately in Git-ignored
`data/vercel-preview/preview.env`. No values belong in this document or chat.
The owner explicitly approved the payload and destination below after the initial
automatic review rejection. The eleven original values were saved in **Preview
only**, followed by the public `NODE_OPTIONS` runtime fix. The five secret values
use API type `sensitive`; the seven configuration values use `plain`. Secrets
were not displayed or included in the uploaded source.

Destination: **Preview** environment of
`hadisssurya-1225/staycrew-v2`, identified by the exact IDs above.

| Key | Purpose | Verified storage |
|---|---|---|
| `DATABASE_URL` | Verified Supabase Transaction pooler URL containing the restricted `staycrew_runtime` credential | Secret |
| `SESSION_SECRET` | Newly generated stable preview session/state encryption secret | Secret |
| `SEED_ADMIN_PASSWORD` | Newly generated synthetic preview Admin password | Secret |
| `SLACK_SIGNING_SECRET` | Newly generated synthetic webhook test signing secret | Secret |
| `CRON_SECRET` | Newly generated authorization secret for the preview drain route | Secret |
| `SEED_ADMIN_USERNAME` | Synthetic preview Admin username | Config |
| `DATABASE_POOL_MAX` | Pool size 2 | Config |
| `DATABASE_CA_FILE` | `config/certs/supabase-root-2021.crt` | Config |
| `ASSISTANT_TEST_STUB` | `1`, synthetic model response | Config |
| `SLACK_TEST_STUB` | `1`, no outbound Slack message | Config |
| `SLACK_CHANNEL_ID` | Synthetic channel identifier | Config |
| `NODE_OPTIONS` | `--experimental-require-module`, required by the existing static-file dependency on Vercel | Config |

The restricted database credential lets the backend read and modify the eight
application tables, but does not grant ownership, DDL, superuser, or bypass-RLS
access. Production environment variables are outside this preview write.

## Pull-request checks and Git Preview deployment

`.github/workflows/preview-checks.yml` adds automated checks on pull requests and
manual workflow dispatch, including private repositories. It uses the existing
mise tool versions and frozen pnpm lockfile, then runs typechecking, unit tests
(including both compiled startup modes), and the disposable PostgreSQL/HTTP
suite. It needs no hosted database credentials, model key, Slack token, or Vercel
token. The existing course/Fly workflow remains operational during migration.

The replay records a comparison with the original `v1.0` baseline. CI fetches full
history and restores that ref locally at the verified commit
`fcada1f5129d3d4b60697dbc3a7e5639b365b138` if the tag is absent; an existing tag
must resolve to that same commit. This does not publish or replace a remote tag.

The workflow passed `actionlint` in the official container, image digest
`sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667`.
The commands it invokes most recently passed locally: 299 unit tests, 35
PostgreSQL tests, and 19 HTTP contracts. GitHub run results are available in the
[pull request checks](https://github.com/hadissuryaalamin/StayCrewV2/pull/1/checks).

Preview deployment uses Vercel's native Git integration. CI checks and native
Preview builds run independently; CI is not yet a deployment gate. `vercel.json` sets
`git.deploymentEnabled.main` to `false`, preventing Git-triggered deployment from
`main`. This configuration is present on the remote default branch. Unspecified
branches remain enabled,
as documented in [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration).

The owner approved publication and merged [PR #1](https://github.com/hadissuryaalamin/StayCrewV2/pull/1)
into `main` at `89bccabad3663fa5e929f37e17c932b69f370cae`. Its tree matches the
head verified by the successful [GitHub check run](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/45073201300).
The three preceding migration commits are retained. The separate PostgreSQL
status documentation was subsequently committed at `92b44b2`, now on remote `main`.

The repository is connected to the existing Vercel project listed above. The
GitHub App installation was limited to `hadissuryaalamin/StayCrewV2`. No additional
project was created. A dedicated branch, `preview/git-integration-check`, points
to `56f629950e41fcddfbb2123681277d792aa1eb59`, an empty verification commit with
the same source tree as `92b44b2`. Creating that branch triggered Vercel's native
Git build automatically; no deployment API or separate deployment job was used.

The Git Preview is **READY** at
[StayCrewV2 Git Preview](https://staycrew-v2-mwde7bkvj-hadisssurya-1225.vercel.app),
deployment `dpl_CYchuryxqt9UQJNLTshUdripK3B1`. Its metadata records `source: git`,
the verification branch and commit above, and function region `syd1`. The native
Git deployment API reports `target: null`; runtime logs explicitly identify the
environment as `preview`. Only the branch alias was assigned to this deployment.

The login page was opened through the owner's normal Vercel-authenticated
browser session. Runtime logs confirm HTTP 200 for `/` and `/style.css`, and the
expected HTTP 401 for unauthenticated `/api/me`. The rendered login form is
visible. No temporary sharing link was created, and project authentication
remains enabled. This smoke check did not repeat authenticated write workflows.

See [Vercel's GitHub Actions guidance](https://vercel.com/kb/guide/how-can-i-use-github-actions-with-vercel)
for the distinction between CI checks and native Git deployments.

## Deployment and remaining acceptance

Use an explicit API target `staging` for Preview. The first request, with target
omitted, unexpectedly produced a Production-labelled record; its build failed
before the app ran. A cancellation attempt found it already in ERROR. The first
two builds rejected custom `functions` patterns before dependency installation.
The successful native Fastify build omits those overrides and explicitly uses
`staging`. No successful Production deployment or production alias cutover was
performed. Git auto-deployment is now connected for enabled branches; `main`
remains disabled in `vercel.json`.

The successful build is protected by Vercel Authentication. The initial request
for a temporary sharing link was rejected by automatic approval review. The
owner subsequently gave explicit permission for a 23-hour link, and the first
replacement build was tested through that link. After the ESM runtime fix,
automatic review rejected a share link for the new immutable deployment URL,
stating that the prior permission covered the old deployment only. Explicit
permission naming a replacement URL is required before creating its share link.
The owner instead used their normal authenticated browser for the latest
handler-fix deployment and confirmed the login page. Protection stays enabled;
no share link was created for that deployment. The local session has no Vercel
CLI token or development OIDC token.

1. Completed: save values in Preview only, verifying key names and storage types.
2. Completed: deploy the reviewed file set to the exact project/workspace with
   Node.js 24; verify target `staging`, state `READY`, and region `syd1`.
3. Confirmed on Vercel: startup, root login page, stylesheet, and unauthenticated
   `/api/me`, Admin login, the home page/scripts, and authenticated property and
   leaderboard reads across instances. Check `/readme/` and Admin/Cleaner write access
   boundaries, property claims, polling updates, and persistence across instances.
4. Completed with stubs: signed synthetic Slack acknowledgement, worker
   completion without a drain call, duplicate delivery, and authenticated
   checkpoint recovery through the hosted drain endpoint. Proposal consumption
   across Supabase pools was verified with local tool execution. The deployed
   live-model confirmation loop was subsequently verified in the separate staged
   Production build, including two authorized real Slack messages; see
   [Production provider acceptance](../migrations/production-provider-acceptance-2026-11-23.md).
   Recurring recovery remains open. This Preview suite itself made no paid model
   request and sent no real Slack message.
5. Record the URL and aggregate results. Arrange real provider credentials and a
   suitable recovery schedule separately before production acceptance.

No production snapshot has been transferred. Preview bootstrap/tests can add
synthetic rows to the selected Supabase database. Before any later
production import, stop preview writes and remove only the preview fixtures;
the importer must still refuse a nonempty target. Keep preview secrets and stub
flags separate from production. Owner access has since been verified through
the Session pooler on this IPv4 network; no paid IPv4 add-on is needed for that
verified import/export path. Follow the current [cutover guide](production-cutover.md).

Sources: [Fastify on Vercel](https://vercel.com/docs/frameworks/backend/fastify),
[function configuration](https://vercel.com/docs/project-configuration/vercel-json#functions),
[environment variables](https://vercel.com/docs/environment-variables).
