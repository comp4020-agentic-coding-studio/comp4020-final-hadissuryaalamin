import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { createEvalFixture, context } from "../../evals/fixtures.ts";
import { claimProperty } from "../features/preferred-property/claims/index.ts";
import { getProposal, setProposal } from "./proposal-store.ts";
import { runTool } from "./tools.ts";
import { createAssistantTelemetry } from "./telemetry.ts";

let db: ReturnType<typeof createEvalFixture>;
let exporter: InMemorySpanExporter;
let provider: TracerProvider;
let telemetry: ReturnType<typeof createAssistantTelemetry>;
beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "outcomes-synthetic-fixture-session");
  db = createEvalFixture();
  exporter = new InMemorySpanExporter();
  provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
  telemetry = createAssistantTelemetry(provider, { ASSISTANT_TELEMETRY: "1" });
});
afterEach(async () => { await provider.shutdown(); db.close(); vi.unstubAllEnvs(); });
const ctx = () => ({ ...context(db, "alice"), telemetry });
const outputs = () => exporter.getFinishedSpans().map((span) => {
  const value = span.attributes["langfuse.observation.output"];
  return typeof value === "string" ? JSON.parse(value) : undefined;
});

it("distinguishes a stored proposal from a committed claim and does not export its contents", async () => {
  await runTool("propose_claim_property", ctx(), { property_id: 4 });
  expect(db.prepare("SELECT count(*) AS count FROM picks WHERE property_id=4").get()).toEqual({ count: 0 });
  expect(getProposal(db, 2)).toMatchObject({ type: "claim_property" });
  await runTool("execute_pending_action", { ...ctx(), pendingProposalId: getProposal(db, 2)!.id });
  expect(db.prepare("SELECT cleaner_id FROM picks WHERE property_id=4").get()).toEqual({ cleaner_id: 2 });
  expect(getProposal(db, 2)).toBeUndefined();
  expect(outputs()).toEqual([{ outcome: "proposal_created" }, { outcome: "claim_created" }]);
  expect(exporter.getFinishedSpans().map((span) => span.name)).toEqual([
    "Claim proposal: proposal_created", "Confirm claim: claim_created",
  ]);
  expect(JSON.stringify(exporter.getFinishedSpans().map((span) => span.attributes))).not.toMatch(/alice|Unit 4|Example Street|propertyId|description/);
});

it.each([
  [undefined, "alice", "invalid_input"],
  [1, "alice", "already_claimed"],
  [999, "alice", "property_not_found"],
  [4, "carol", "no_free_slot"],
  [4, "admin", "cleaner_profile_missing"],
] as const)("records actual proposal refusal for %s/%s without a write", async (propertyId, actor, outcome) => {
  const actorContext = { ...context(db, actor), role: "cleaner" as const, telemetry };
  const before = db.prepare("SELECT * FROM picks ORDER BY id").all();
  await runTool("propose_claim_property", actorContext, propertyId === undefined ? {} : { property_id: propertyId });
  expect(outputs()).toEqual([{ outcome }]);
  expect(db.prepare("SELECT * FROM picks ORDER BY id").all()).toEqual(before);
  expect(getProposal(db, actorContext.userId)).toBeUndefined();
});

it("records a confirmation race as already_claimed even though the tool completed", async () => {
  await runTool("propose_claim_property", ctx(), { property_id: 4 });
  expect(await claimProperty(db, 3, 4)).toMatchObject({ ok: true });
  await runTool("execute_pending_action", { ...ctx(), pendingProposalId: getProposal(db, 2)!.id });
  expect(outputs().at(-1)).toEqual({ outcome: "already_claimed" });
  const last = exporter.getFinishedSpans().at(-1)!;
  expect(last.attributes["langfuse.observation.metadata.status"]).toBe('"completed"');
  expect(db.prepare("SELECT cleaner_id FROM picks WHERE property_id=4").get()).toEqual({ cleaner_id: 3 });
  expect(getProposal(db, 2)).toBeUndefined();
});

it("does not confuse an unavailable proposal version with a successful confirmation", async () => {
  await runTool("propose_claim_property", ctx(), { property_id: 4 });
  const proposal = getProposal(db, 2)!;
  await runTool("execute_pending_action", { ...ctx(), pendingProposalId: null });
  expect(outputs().at(-1)).toEqual({ outcome: "no_pending_proposal" });
  expect(getProposal(db, 2)?.id).toBe(proposal.id);
  expect(db.prepare("SELECT count(*) AS count FROM picks WHERE property_id=4").get()).toEqual({ count: 0 });
});

it("records role rejection without executing the stored action", async () => {
  setProposal(db, 2, "review_batch", { items: [] }, "SYNTHETIC_PRIVATE_DESCRIPTION");
  await runTool("execute_pending_action", ctx());
  expect(outputs()).toEqual([{ outcome: "forbidden" }]);
});

it("only generates Preview output from allowlisted values", async () => {
  const secret = "SYNTHETIC_PRIVATE_OUTPUT";
  await telemetry.observe("tool", {}, (scope) => scope.update({ outcome: "claim_created", input: secret, output: secret }));
  await telemetry.observe("tool", {}, (scope) => scope.update({ outcome: secret, output: { password: secret } }));
  expect(outputs()).toEqual([{ outcome: "claim_created" }, undefined]);
  expect(JSON.stringify(exporter.getFinishedSpans().map((span) => ({ name: span.name, attributes: span.attributes })))).not.toContain(secret);
});
