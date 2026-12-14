# HTTP and real-time contracts

These tests exercise a running StayCrew app: authentication, role boundaries,
property claims, assistant actions, Slack requests, real-time updates, and the
Stocktake route and access contracts. Application and tooling unit tests live
beside their implementations.

Start a disposable test app with `SESSION_SECRET`, `SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD`,
`ASSISTANT_TEST_STUB=1`, `SLACK_TEST_STUB=1`, `SLACK_SIGNING_SECRET`, and
`SLACK_CHANNEL_ID` configured, then run `pnpm check`. Set `APP_URL` if the app
is not listening at `http://localhost:8080`. Use disposable data: these tests
create and modify application records.

`pnpm check:postgres` starts an isolated PostgreSQL container, runs database
checks, and starts its own seeded app for these HTTP/WebSocket contracts. It
resets the Stocktake tables and sequences before the HTTP run, so
`stocktake.test.ts` and `stocktake-access.test.ts` start from a known state.
The application CI workflow runs those checks with both assistant orchestration
modes and preserves scripted evaluation reports. Secret scanning runs separately.
