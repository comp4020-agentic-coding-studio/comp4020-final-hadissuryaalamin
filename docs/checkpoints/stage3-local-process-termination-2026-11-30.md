# Stage 3 checkpoint: local process termination and durable recovery

Date: 30 November 2026 (Australia/Sydney).

This records the first local termination run. The later
[closeout record](stage3-closeout-2026-11-30.md) includes the hardened rerun
with a fresh per-run account, current test counts and hosted exporter-failure
acceptance. Historical report paths and counts below describe the earlier run.

The compiled application recovered its saved reply after its local process
was abruptly terminated. The isolated hosted Preview PostgreSQL database
preserved the committed claim, encrypted reply and active job lease. A fresh
process respected that lease, then completed attempt 2 without a model call
or another claim. This is local process termination evidence; no Vercel
process was stopped and no Cloud telemetry was exported.

## Rehearsal boundary

`scripts/stage3-preview/rehearse.ts --crash` runs the LangGraph mode against
the existing synthetic Preview fixture. It modifies only its private compiled
Slack client to pause at the real worker's saved-reply checkpoint. The parent
receives an IPC marker, sends `SIGKILL` only to that freshly spawned child,
and starts another child from the same compiled package.

The ordinary source package, application Slack client and deployed Preview
are unchanged. A package regression assertion confirms that the rehearsal
driver is excluded from deployment artifacts. Invalid database/model/Slack
settings still fail the existing Preview guard. No control route, runtime
termination flag in the deployed application, new Vault transfer, scheduler,
paid model request or real Slack send was introduced.

## Verified sequence

1. Auth and role checks pass; a scripted status query and claim proposal run.
   Unit 4 remains unclaimed until the separate confirmation.
2. Confirmation commits one Unit 4 claim and checkpoints its encrypted reply.
   The private sender pauses before reporting delivery success or failure.
3. The parent force-terminates its child with `SIGKILL`. PostgreSQL still
   reports a processing job with attempt 1 and the identical saved ciphertext.
   The failure handler has not requeued this job.
4. A different child PID starts. Authorized recovery before lease expiry
   processes zero jobs. The test waits the remaining 179,466 ms of the real
   180-second lease; it does not rewrite the job's availability timestamp.
5. Authorized recovery after expiry processes one job, reuses the saved reply
   and completes attempt 2. Saved input/reply are erased. Claim count stays
   one and assistant usage stays at three requests across this recovery step.

IPC counts six loopback model calls before termination (status, proposal and
confirmation, two calls each), and zero calls from the fresh process during
recovery. The three usage rows include the preliminary status query. Later
SOP/refusal/status checks bring the full rehearsal to six usage rows, which
are removed with its test-owned claim, proposal and jobs.

## Validation and remaining scope

The forced-termination run passes 15 HTTP checks in LangGraph mode and restores
the fixture. The ordinary rehearsal still passes 14 HTTP checks and six usage
rows per selector. Typechecking, all 495 unit tests per selector and the
18 targeted Preview tests pass. Final database checks verify four users,
31 fictional SOP chunks, two original picks and zero jobs, proposals or usage.

[GitHub CI run 15](https://github.com/hadissuryaalamin/StayCrewV2/actions/runs/46399827517)
passed for `a67c4a7`. That run precedes these uncommitted rehearsal changes;
no new GitHub execution is claimed. The selected normal package is ignored
`data/stage3-preview/packages/5e189954-0202-45bb-84af-5e2e22706fe0/`.
Private evidence is retained in:

- `data/stage3-preview/rehearsal-e7c83d6f-e65b-4f4d-a692-b3c07c7d199a/`
  for the crash run, CI receipt and unit reports.
- `data/stage3-preview/rehearsal-d668603c-eaa4-4a8d-bec2-8be9525e14eb/`
  for the normal rehearsal regression check.

The injected pause exists only in the private local compiled copy. This does
not establish Vercel runtime termination/timeout behavior, telemetry surviving
an abrupt exit, or delivery after Slack accepts a reply before checkpointing
completion. A permanent scheduler, real Slack delivery and Stage 3 Production
rollout remain separate. No deployment, commit, push or Production change
occurred in this checkpoint.
