# Synthetic Stage 3 Preview

Operator tooling for the isolated `pkfgxqnjozfjkfzsflpo` Preview database.
The normal application entrypoint and default Vercel package do not import
these modules. No command below deploys or exports telemetry.

Use the pinned Node 24.21.0 environment and installed dependencies.

```powershell
# Prepares private credentials and seed SQL locally; does not apply it.
node scripts/stage3-preview/prepare-data.ts

# Builds a source-only package under ignored data/stage3-preview/packages/.
node scripts/stage3-preview/prepare.ts

# After the reviewed seed is applied only to the new, empty Preview project:
node scripts/stage3-preview/rehearse.ts --package <prepared-directory> --seed <private-seed-directory>
```

The currently approved seed is already applied. Read ignored
`data/stage3-preview/session.json` for the selected package, seed directory,
private environment/logins and successful rehearsal report. Do not apply a
new seed to the populated database or discard the original credentials.
The SQL checks the Preview-specific role and empty tables before inserting
anything in one transaction. Application migrations remain unchanged.

The package contains the original server as `src/application.ts`, a small
Preview-only `src/server.ts` loader, the fixed model protocol server and its
synthetic case definitions. Its provenance manifest is outside the package.
Private env files, seed SQL, logs, models, data and tests are excluded.
The generated configuration disables all automatic Git deployments.

The wrapper requires Preview mode, the exact restricted database login,
the synthetic model/token, the real assistant loop and the no-op Slack sender.
It replaces the model URL with its own loopback listener. Invalid settings
return a generic 503 before importing the application. No public model-control
or fixture-reset route is added. Other model messages return a generic error;
there is no live model fallback.

Supported exact messages:

- `What is my username, rank, score and how many slots do I have left?`
- `Claim Unit 4 for me.`
- `Yes, confirm that claim.`
- `No, cancel that.`
- `Who can arrange the return of a guest wallet?`
- `Is Unit 4 cleaned and ready for the next guest?`

Each SDK request is resolved from its own message/tool-result history; model
plans are not shared between concurrent conversations. SOP replies select
their citation from actual retrieved evidence. Existing auth, proposal,
confirmation, citation and usage logic remains authoritative.

The rehearsal compiles the package and starts its request handler locally
against the isolated hosted database. It checks 12 HTTP requests per selector,
including auth/validation, proposal versus confirmed writes, a cited SOP,
refusal and a signed synthetic Slack event. It verifies six usage rows per
selector and removes only its test claim/proposal/job/usage afterward. It must
run before a deployment admits other traffic; do not run its cleanup against
a shared or populated operational installation.

Cloud telemetry is disabled in the prepared private env. An approved hosted
run must separately review the Preview environment, any Tokyo key transfer,
test-trace identification, deployment and access. No Vercel build, hosted
`waitUntil` acceptance, failed-delivery recovery or Cloud trace ingestion is
established by this local rehearsal. Slack's no-op sender does not simulate a
delivery failure. See the [checkpoint](../../docs/checkpoints/stage3-preview-fixture-driver-2026-11-30.md).
