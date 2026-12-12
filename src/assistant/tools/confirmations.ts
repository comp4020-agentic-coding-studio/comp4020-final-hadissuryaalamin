import { actorLabel, audit, type Outcome } from "../../audit.ts";
import { createCleanerAccountFromHash } from "../../auth/accounts.ts";
import { claimProperty, releaseProperty } from "../../features/preferred-property/claims/index.ts";
import { isUniqueViolation } from "../../db/errors.ts";
import type { ApplicationDatabase } from "../../db/postgres.ts";
import { PostgresDatabase } from "../../db/postgres.ts";
import type { PickRow, PropertyRow } from "../../db/types.ts";
import { createProperty, propertyLabel } from "../../features/preferred-property/properties/index.ts";
import { applyReviewBatch, type ReviewBatchItem } from "../../features/preferred-property/reviews/index.ts";
import { clearProposal, withProposal, type Proposal } from "../proposal-store.ts";
import { type TraceOutcome } from "../telemetry.ts";

import type { RunToolContext } from "./context.ts";
import { formatNameList, splitNewProperties } from "./shared.ts";

/** Plain confirmation/failure string for a `claimProperty` result. */
async function claimResultMessage(
  db: ApplicationDatabase,
  result: { ok: true; pick: PickRow } | { ok: false; reason: string },
): Promise<string> {
  if (result.ok) {
    const property = await db.prepare("SELECT * FROM properties WHERE id = ?").get(result.pick.property_id) as
      | PropertyRow
      | undefined;
    return `Claimed ${property?.name ?? `property ${result.pick.property_id}`}.`;
  }
  const messages: Record<string, string> = {
    forbidden: "You don't have a cleaner profile, so you can't claim a property.",
    "property-not-found": "That property no longer exists.",
    "no-free-slot": "You don't have a free slot to claim another property.",
    "already-claimed": "That property was claimed by someone else in the meantime.",
  };
  return messages[result.reason] ?? "Couldn't claim that property.";
}

/** Plain confirmation/failure string for a `releaseProperty` result. */
async function releaseResultMessage(
  db: ApplicationDatabase,
  result: { ok: true; pick: PickRow } | { ok: false; reason: string },
): Promise<string> {
  if (result.ok) {
    const property = await db.prepare("SELECT * FROM properties WHERE id = ?").get(result.pick.property_id) as
      | PropertyRow
      | undefined;
    return `Released ${property?.name ?? `property ${result.pick.property_id}`}.`;
  }
  const messages: Record<string, string> = {
    "not-found": "That claim no longer exists.",
    forbidden: "That claim doesn't belong to you.",
  };
  return messages[result.reason] ?? "Couldn't release that claim.";
}

/**
 * Carries out whatever is in `getProposal(ctx.db, ctx.userId)` -- the only code path
 * in this file that actually writes picks/reviews/cleaners/properties --
 * dispatching on the proposal's `type` across every kind a propose_* tool
 * can store. PostgreSQL consumes the proposal and applies the action in one
 * transaction; an interrupted transaction restores both. Returns
 * "Nothing pending to confirm." when its captured version is unavailable.
 */
export async function executePendingAction(ctx: RunToolContext, outcome: (value: TraceOutcome) => void): Promise<string> {
  const result = await withProposal(ctx.db, ctx.userId, ctx.pendingProposalId, (proposal) => executeProposal(ctx, proposal, outcome));
  if (result === undefined) outcome("no_pending_proposal");
  return result ?? "Nothing pending to confirm.";
}

async function executeProposal(ctx: RunToolContext, proposal: Proposal, outcome: (value: TraceOutcome) => void): Promise<string> {
  const cleanerAction = ["claim_property", "release_property"].includes(proposal.type);
  if (cleanerAction ? ctx.role !== "cleaner" : ctx.role !== "admin") {
    outcome("forbidden");
    return "That action is not available to your role.";
  }
  const log = async (action: string, outcome: Outcome, detail: string) => {
    const entry={ ...await actorLabel(ctx.db, ctx.userId), via: ctx.via ?? "assistant", action, outcome, detail };
    if (ctx.db instanceof PostgresDatabase) ctx.db.afterCommit(() => audit(entry));
    else audit(entry);
  };

  switch (proposal.type) {
    case "claim_property": {
      const data = proposal.data as { propertyId: number };
      const result = await claimProperty(ctx.db, ctx.userId, data.propertyId);
      await log(
        "claim",
        result.ok ? "ok" : "refused",
        result.ok
          ? `${await propertyLabel(ctx.db, data.propertyId)} into slot ${result.pick.slot}`
          : `${await propertyLabel(ctx.db, data.propertyId)} (${result.reason})`,
      );
      const resultOutcome = result.ok ? "claim_created" : ({
        forbidden: "cleaner_profile_missing", "property-not-found": "property_not_found",
        "no-free-slot": "no_free_slot", "already-claimed": "already_claimed",
      } as const)[result.reason];
      // Publish a successful PostgreSQL claim only after the enclosing transaction commits.
      if (ctx.db instanceof PostgresDatabase) ctx.db.afterCommit(() => outcome(resultOutcome));
      else outcome(resultOutcome);
      return claimResultMessage(ctx.db, result);
    }
    case "release_property": {
      const data = proposal.data as { pickId: number };
      const before = await ctx.db.prepare("SELECT property_id FROM picks WHERE id = ?").get(data.pickId) as
        | { property_id: number }
        | undefined;
      const result = await releaseProperty(ctx.db, ctx.userId, data.pickId);
      await log(
        "release",
        result.ok ? "ok" : "refused",
        `${before ? await propertyLabel(ctx.db, before.property_id) : `pick ${data.pickId}`}${result.ok ? "" : ` (${result.reason})`}`,
      );
      return releaseResultMessage(ctx.db, result);
    }
    case "review_batch": {
      const data = proposal.data as { items: ReviewBatchItem[] };
      await applyReviewBatch(ctx.db, data.items);
      await log("review-batch", "ok", `${data.items.length} review(s)`);
      return `Submitted ${data.items.length} review(s).`;
    }
    case "create_cleaners": {
      const data = proposal.data as { rows: { username: string; passwordHash: string }[] };
      let created = 0;
      const failed: string[] = [];
      for (const row of data.rows) {
        try {
          await createCleanerAccountFromHash(ctx.db, row.username, row.passwordHash);
          created++;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          failed.push(row.username);
        }
      }
      const createdNames = data.rows.map((r) => r.username).filter((n) => !failed.includes(n));
      if (createdNames.length > 0) await log("create-cleaner", "ok", createdNames.join(", "));
      if (failed.length > 0) await log("create-cleaner", "refused", `${failed.join(", ")} (username taken)`);
      let message = `Created ${created} cleaner account(s).`;
      if (failed.length > 0) {
        message += ` Failed (duplicate username): ${formatNameList(failed)}.`;
      }
      return message;
    }
    case "create_properties": {
      const data = proposal.data as { rows: { name: string; address: string }[] };
      const { fresh, taken } = await splitNewProperties(ctx.db, data.rows);
      for (const row of fresh) {
        await createProperty(ctx.db, row.name, row.address);
      }
      if (fresh.length > 0) await log("create-property", "ok", fresh.map((r) => `"${r.name}"`).join(", "));
      if (taken.length > 0) await log("create-property", "refused", `${taken.join(", ")} (name taken)`);
      let message = `Created ${fresh.length} propert${fresh.length === 1 ? "y" : "ies"}.`;
      if (taken.length > 0) message += ` Skipped, already exist: ${formatNameList(taken)}.`;
      return message;
    }
    default:
      outcome("action_not_supported");
      return "That pending action is no longer supported.";
  }
}

/** Discards the pending proposal for `ctx.userId`, if any, without carrying it out. */
export async function cancelPendingAction(ctx: RunToolContext): Promise<string> {
  const hadProposal = await clearProposal(ctx.db, ctx.userId, ctx.pendingProposalId);
  return hadProposal ? "Cancelled." : "Nothing was pending.";
}
