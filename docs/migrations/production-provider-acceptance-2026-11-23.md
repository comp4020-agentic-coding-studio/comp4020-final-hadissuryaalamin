# Staged Production provider acceptance — 23 November 2026

The Production candidate passed six real AI turns and two authorized Slack
messages before importing course data or assigning a live domain. The owner
explicitly authorized an initial US$1 AI budget and the two fixed messages in
`#top-performer-cleaners`, workspace Short-Stay Management System.

| Field | Evidence |
|---|---|
| Deployment | `dpl_HdDkLMUEWMSdtqWwEnry4ez7DFAZ`, Production, READY, `syd1` |
| Revision | `8fcd9229fe8e01ff86d94edf757e740db03798ca` |
| Release state | Staged with `--prod --skip-domain`; no live alias or webhook change |
| Application environment | Restricted `staycrew_production` login, verified TLS, real providers, no test stubs |
| Initial HTTP checks | 15 passed: static assets, login/read/logout, unauthenticated access denied |
| AI model | `claude-sonnet-5`, direct Anthropic API |
| AI usage | 20,995 input tokens, 636 output tokens across six application turns |
| Estimated AI charge | US$0.04835 at US$2/input million and US$10/output million tokens |
| Slack messages | One fixed test marker and one fixed threaded reply, both confirmed by Slack API success |
| Cleanup | All fixture rows removed; fingerprint of every pre-existing row unchanged |
| Follow-up checks | No error/fatal runtime log groups in the scoped 15-minute window; zero Supabase security advisor findings |
| Private evidence | `data/production-setup/candidate-http-verification.json`, `live-acceptance.json` |

Six application turns may each contain multiple provider requests. Usage is the
sum recorded by the deployed model loop, not a claim of six individual API
requests. The charge is a token-based estimate, not an invoice. Rates were
checked against [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing).

## Verified behavior

1. The live model looked up the synthetic Cleaner's rank and remaining slots.
2. A claim request created an encrypted pending proposal for the exact fixture
   property, with no pick written.
3. An explicit refusal cleared that proposal and left picks empty.
4. A second request staged a new proposal without claiming the property.
5. Confirmation in a later HTTP request consumed the stored proposal and wrote
   exactly one pick.
6. Repeated confirmation left one pick and no pending proposal.

The Production Slack signing secret also passed a signed URL-verification
challenge. For outbound acceptance, the test posted the authorized marker,
stored an encrypted fixed reply checkpoint, expired its simulated abandoned
lease, and called the staged authenticated recovery endpoint. The worker
recovered the checkpoint, posted the reply to the marker's thread, and cleared
payload, response, and lease token. The stale worker could not checkpoint.
Recovery made no additional AI call; the usage row count remained six.

The old source Slack handler ignores bot messages, verified against its deployed
revision before posting the marker. The source webhook was not changed.

## Limits and next gates

This verifies the real model confirmation loop and outbound Slack recovery in
the staged Production artifact. The signed challenge was synthetic, and recovery
was invoked manually. Actual Slack event delivery to the new live URL, recurring
scheduler execution, private imported Admin login, final data import/export and
restore, and traffic cutover remain required.

The private one-shot harness refuses another run until its evidence is reviewed.
Temporary share access must be revoked by the owner and anonymously verified
before final data import. Follow [the cutover guide](../guides/production-cutover.md).
