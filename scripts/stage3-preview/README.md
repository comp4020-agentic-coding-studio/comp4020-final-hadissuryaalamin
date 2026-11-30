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

# Explicit ten-minute exporter-fault package; normal packages keep the Cloud exporter.
node scripts/stage3-preview/prepare.ts --exporter-faults

# After the reviewed seed is applied only to the new, empty Preview project:
node scripts/stage3-preview/rehearse.ts --package <prepared-directory> --seed <private-seed-directory>

# Stops only its own local test process, then waits the real three-minute lease.
node scripts/stage3-preview/rehearse.ts --package <prepared-directory> --seed <private-seed-directory> --crash
```

The currently approved seed is already applied. Read ignored
`data/stage3-preview/session.json` for the selected package, seed directory,
private environment/logins and successful rehearsal report. Do not apply a
new seed to the populated database or discard the original credentials.
The SQL checks the Preview-specific role and empty tables before inserting
anything in one transaction. Application migrations remain unchanged.
Rehearsals create a nonce-named Cleaner for each run and keep its password only
in memory. Cleanup checks its generated ID and username before deleting only
that actor's data and exact event IDs. The original fixture accounts remain.

The package contains the original server as `src/application.ts`, a small
Preview-only `src/server.ts` loader, the fixed model protocol server and its
synthetic case definitions. Its provenance manifest is outside the package.
Private env files, seed SQL, logs, models, data and tests are excluded.
The generated configuration disables all automatic Git deployments.
The generated loader directly imports `fastify` so Vercel's Fastify preset
can identify its entrypoint before the guarded lazy application import.

The optional `--crash` rehearsal uses LangGraph and instruments only its private
compiled Slack client. It pauses after the real reply checkpoint, terminates
that local child with `SIGKILL` and starts a different process. An early
authorized recovery call must process zero jobs; recovery after the natural
180-second lease must reuse the reply with zero additional model calls.
The source package excludes this harness and its pause hook. No Vercel process
is terminated and no Cloud telemetry is exported by this rehearsal.
The first completed run and its limits are recorded in the
[local termination checkpoint](../../docs/checkpoints/stage3-local-process-termination-2026-11-30.md).

`--exporter-faults` adds an explicitly separate collector and exporter wrapper
only to that acceptance package. The real SDK sends to a loopback HTTP sink
using synthetic headers: proposal exports are rejected with HTTP 400, and
claim-confirmation exports stall to exercise the configured timeout. The
package rejects all incoming work after ten minutes. The local rehearsal
detects its manifest flag and uses synthetic Langfuse keys; actual Cloud
credentials are never forwarded to the collector. This option does not alter
normal packaging, application behavior, or the owner's Langfuse project.

The wrapper requires Preview mode, the exact restricted database login,
the synthetic model/token, the real assistant loop and a synthetic Slack sender.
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
against the isolated hosted database. It checks 14 HTTP requests per selector,
including auth/validation, proposal versus confirmed writes, a cited SOP,
refusal, signed synthetic Slack events and failed-confirmation recovery. It
verifies six usage rows per
selector and removes only its test claim/proposal/job/usage afterward. It must
run before a deployment admits other traffic; do not run its cleanup against
a shared or populated operational installation.

Cloud telemetry is disabled in the prepared private env. An approved hosted
run must separately review the Preview environment, any Tokyo key transfer,
test-trace identification, deployment and access. No Vercel build, hosted
`waitUntil` acceptance, hosted failed-delivery recovery or Cloud trace ingestion is
established by the local rehearsal alone. See the original
[checkpoint](../../docs/checkpoints/stage3-preview-fixture-driver-2026-11-30.md).

After separate owner approval, a hosted Preview passed normal-path proposal,
confirmation, SOP and simulated Slack checks with Tokyo trace read-back.
The branch-only configuration and protected deployment are recorded in the
[hosted checkpoint](../../docs/checkpoints/stage3-hosted-tracing-2026-11-30.md).

The generated package now replaces only its own Slack client with
`createPreviewReplySender`. Ordinary synthetic threads succeed without a
network call. To exercise saved-reply recovery, use the same
`stage3-delivery-retry-<UUID>` for a signed event's ID and thread timestamp.
Its first delivery fails after the real worker checkpoints the reply; a later
attempt succeeds using durable state. This adds no public control endpoint
and does not modify the normal application Slack client.

The compiled rehearsal makes only that fixture job due immediately and checks
the existing authorized recovery endpoint. Separate hosted acceptance waits
the natural 30-second backoff and verifies the failed send and saved-reply
retry through Cloud API read-back. See the
[retry checkpoint](../../docs/checkpoints/stage3-hosted-delivery-retry-2026-11-30.md).
The reviewed `enable-recovery.sql`, `scheduler-probe.sql` and
`stop-scheduler-probe.sql` prepare a temporary automatic-recovery probe on the
isolated Preview database. The extensions are installed and the complete
scheduler setup passed an inert, rollback-only SQL check. After explicit owner
approval of the temporary JWT/signature transfer to Vault, the hosted probe
also recovered a saved reply automatically. The next tick unscheduled the
completed probe; its Vault entry and access link were removed afterward.
There is currently no probe job or secret. See the
[scheduler review](../../docs/checkpoints/stage3-scheduler-probe-review-2026-11-30.md)
and [acceptance evidence](../../docs/checkpoints/stage3-scheduled-recovery-2026-11-30.md).
A permanent recurring caller and actual Vercel process termination remain
outside the verified scope. Local process termination and hosted exporter
rejection/timeout are verified separately. See the
[Stage 3 closeout](../../docs/checkpoints/stage3-closeout-2026-11-30.md)
for the complete acceptance boundary and latest evidence.
