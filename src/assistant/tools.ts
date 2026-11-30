// Anthropic tool-use schemas + role-scoped dispatch: epic.md "assistant"
// section, task 002 (read-only tools) and task 003 (write-proposing tools).
// Wraps task 001's read-only query functions (src/api/cleaner.ts,
// src/api/admin.ts) as tools an LLM can call, plus the propose_* tools added
// in task 003: these validate a claim/release WITHOUT writing, and on
// success stash a human-readable description via setProposal (see
// ./proposals.ts) for the two-turn confirm flow. No tool in this file ever
// writes to picks directly -- execute_pending_action (task 004) is the only
// code path that does.

import type { ApplicationDatabase } from "../db/postgres.ts";
import { getMyStatus, getLeaderboard, getPropertiesList, claimProperty, releaseProperty } from "../api/cleaner.ts";
import {
  getReviewsSummary,
  createProperty,
  applyReviewBatch,
  propertyNameTaken,
  type ReviewBatchItem,
} from "../api/admin.ts";
import { createCleanerAccountFromHash } from "../auth/accounts.ts";
import { hashPassword } from "../auth/password.ts";
import { PostgresDatabase } from "../db/postgres.ts";
import { isUniqueViolation } from "../db/errors.ts";
import { setProposal, clearProposal, withProposal, type Proposal } from "./proposals.ts";
import { parseReviewsCsv, parseCleanersCsv, parsePropertiesCsv } from "./csv.ts";
import { capForRank } from "../ranking/index.ts";
import type { CleanerRow, PickRow, PropertyRow } from "../db/types.ts";
import { actorLabel, audit, type Outcome } from "../audit.ts";
import { propertyLabel } from "../api/cleaner.ts";
import { searchManuals } from "../rag/search.ts";
import { disabledTelemetry, type AssistantTelemetry, type TraceOutcome } from "./telemetry.ts";

/** The `{ name, description, input_schema }` shape the Anthropic SDK's `tools` param expects. */
export interface ToolSchema {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

const EMPTY_INPUT_SCHEMA = { type: "object" as const, properties: {} };

export const SEARCH_MANUALS: ToolSchema = {
  name: "search_manuals",
  description: "Search shared cleaner SOPs using query only. Every signed-in Cleaner/Admin can read them, even without property claims. Do not ask which property: property names are context, not search filters. Documents do not establish live cleaning completion.",
  input_schema: {
    type: "object",
    properties: {
      query: { type: "string", description: "The specific manual question, up to 500 characters." },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

export const GET_MY_STATUS: ToolSchema = {
  name: "get_my_status",
  description: "the current cleaner's own rank, score, claimed properties, and remaining slots.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_LEADERBOARD: ToolSchema = {
  name: "get_leaderboard",
  description: "the full cleaner leaderboard ranked by tier and score.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_PROPERTIES: ToolSchema = {
  name: "get_properties",
  description: "every property and who (if anyone) currently owns it.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_REVIEWS_SUMMARY: ToolSchema = {
  name: "get_reviews_summary",
  description: "this period's review stats: count, how many cleaners reviewed, average stars.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CLAIM_PROPERTY: ToolSchema = {
  name: "propose_claim_property",
  description:
    "Validate claiming a property for the current cleaner (it must be unclaimed and the cleaner must have a free slot) without claiming it yet. On success this stores a pending proposal the user must separately confirm; on failure it explains why and stores nothing.",
  input_schema: {
    type: "object",
    properties: {
      property_id: { type: "integer", description: "The id of the property to claim." },
    },
    required: ["property_id"],
  },
};

export const PROPOSE_RELEASE_PROPERTY: ToolSchema = {
  name: "propose_release_property",
  description:
    "Validate releasing one of the current cleaner's own claimed properties without releasing it yet. On success this stores a pending proposal the user must separately confirm; on failure it explains why and stores nothing.",
  input_schema: {
    type: "object",
    properties: {
      pick_id: { type: "integer", description: "The id of the pick (claim) to release." },
    },
    required: ["pick_id"],
  },
};

export const PROPOSE_REVIEW_BATCH_FROM_FILE: ToolSchema = {
  name: "propose_review_batch_from_file",
  description:
    "Parse an attached CSV (username,stars) into a review batch, matching usernames against existing cleaners, without submitting it yet. On success this stores a pending proposal the user must separately confirm; it always reads the file the user attached, never a filename or content given in the message text.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CREATE_CLEANERS_FROM_FILE: ToolSchema = {
  name: "propose_create_cleaners_from_file",
  description:
    "Parse an attached CSV (username,password) into a batch of new cleaner accounts, flagging any already-taken usernames, without creating them yet. On success this stores a pending proposal the user must separately confirm; it always reads the file the user attached, never a filename or content given in the message text.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CREATE_PROPERTIES_FROM_FILE: ToolSchema = {
  name: "propose_create_properties_from_file",
  description:
    "Parse an attached CSV (name,address) into a batch of new properties, without creating them yet. On success this stores a pending proposal the user must separately confirm; it always reads the file the user attached, never a filename or content given in the message text.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CREATE_CLEANER: ToolSchema = {
  name: "propose_create_cleaner",
  description:
    "Stage a single new cleaner account from a username and password given directly in the conversation (no file needed), without creating it yet. Use this instead of the file-based tool when the user describes just one account in their message.",
  input_schema: {
    type: "object",
    properties: {
      username: { type: "string", description: "The new cleaner's username." },
      password: { type: "string", description: "The new cleaner's password." },
    },
    required: ["username", "password"],
  },
};

export const PROPOSE_CREATE_PROPERTIES: ToolSchema = {
  name: "propose_create_properties",
  description:
    "Stage one or more new properties from name/address pairs given directly in the conversation (no file needed), without creating them yet. Use this instead of the file-based tool when the user describes the properties in their message -- e.g. a numbered range of names sharing a street. Only use an address the user actually gave or confirmed; never invent one -- ask the user for it instead if it's missing.",
  input_schema: {
    type: "object",
    properties: {
      rows: {
        type: "array",
        description: "The properties to create.",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            address: { type: "string" },
          },
          required: ["name", "address"],
        },
      },
    },
    required: ["rows"],
  },
};

export const EXECUTE_PENDING_ACTION: ToolSchema = {
  name: "execute_pending_action",
  description:
    "Carry out the single pending proposal stored for the current user (from a propose_* tool) and clear it. Returns \"Nothing pending to confirm.\" if there isn't one. Only call this after the user has explicitly confirmed the pending action's description.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const CANCEL_PENDING_ACTION: ToolSchema = {
  name: "cancel_pending_action",
  description: "Discard the pending proposal stored for the current user without carrying it out.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

/** Which tools exist for each role. This is the role-scoping boundary — see `runTool`. */
export const TOOLS_FOR_ROLE: Record<"cleaner" | "admin", ToolSchema[]> = {
  cleaner: [
    GET_MY_STATUS,
    GET_LEADERBOARD,
    GET_PROPERTIES,
    SEARCH_MANUALS,
    PROPOSE_CLAIM_PROPERTY,
    PROPOSE_RELEASE_PROPERTY,
    EXECUTE_PENDING_ACTION,
    CANCEL_PENDING_ACTION,
  ],
  admin: [
    GET_LEADERBOARD,
    GET_PROPERTIES,
    GET_REVIEWS_SUMMARY,
    SEARCH_MANUALS,
    PROPOSE_REVIEW_BATCH_FROM_FILE,
    PROPOSE_CREATE_CLEANERS_FROM_FILE,
    PROPOSE_CREATE_PROPERTIES_FROM_FILE,
    PROPOSE_CREATE_CLEANER,
    PROPOSE_CREATE_PROPERTIES,
    EXECUTE_PENDING_ACTION,
    CANCEL_PENDING_ACTION,
  ],
};

export interface RunToolContext {
  db: ApplicationDatabase;
  role: "cleaner" | "admin";
  userId: number;
  /** Trusted backend dependency; never populated from messages, history or graph state. */
  telemetry?: AssistantTelemetry;
  /** Captured by the assistant at request start. null forbids same-turn execution. */
  pendingProposalId?: string | null;
  /** Where the request came from, for the audit log. Defaults to "assistant" (the in-app chat). */
  via?: "assistant" | "slack";
  /** The file the user attached to this message, if any. propose_*_from_file
   * tools read this directly -- never model-supplied input -- so a crafted
   * tool-call argument can never substitute its own CSV content. */
  attachedFile?: { name: string; content: string };
}

/** Score absence is not review absence. Keep public HTTP response shapes stable. */
async function activeReviewCount(db: ApplicationDatabase, cleanerId: number): Promise<number> {
  const row = await db.prepare(`SELECT count(*) AS count FROM reviews WHERE cleaner_id = ?
    AND period = (SELECT max(period) FROM reviews WHERE cleaner_id = ?)`).get(cleanerId, cleanerId) as { count: number };
  return row.count;
}

/**
 * Validates a claim for `ctx.userId` on `input.property_id` WITHOUT writing
 * anything -- same checks `claimProperty` (src/api/cleaner.ts) would hit, in
 * the same order, re-read here rather than imported so this never performs
 * the write `claimProperty` does. On success, stores a pending proposal
 * (see ./proposals.ts) and returns the same human-readable description the
 * model should relay back to the user asking for confirmation. On any
 * failure, returns a plain explanation and stores nothing.
 */
async function proposeClaimProperty(ctx: RunToolContext, input: Record<string, unknown> | undefined,
  outcome: (value: TraceOutcome) => void): Promise<string> {
  const { db, userId } = ctx;
  const propertyId = input?.property_id;
  if (typeof propertyId !== "number") {
    outcome("invalid_input");
    return "I need a valid property_id to propose a claim.";
  }

  const cleaner = await db.prepare("SELECT * FROM cleaners WHERE user_id = ?").get(userId) as
    | CleanerRow
    | undefined;
  if (!cleaner) {
    outcome("cleaner_profile_missing");
    return "You don't have a cleaner profile, so you can't claim a property.";
  }

  const property = await db.prepare("SELECT * FROM properties WHERE id = ?").get(propertyId) as
    | PropertyRow
    | undefined;
  if (!property) {
    outcome("property_not_found");
    return `There's no property with id ${propertyId}.`;
  }

  const existingPick = await db.prepare("SELECT 1 FROM picks WHERE property_id = ?").get(propertyId);
  if (existingPick) {
    outcome("already_claimed");
    return `${property.name} is already claimed by someone else.`;
  }

  const cap = capForRank(cleaner.rank);
  const existingPicks = await db
    .prepare("SELECT slot FROM picks WHERE cleaner_id = ?")
    .all(userId) as { slot: number }[];
  if (existingPicks.length >= cap) {
    outcome("no_free_slot");
    return "You don't have a free slot to claim another property.";
  }

  const user = await db.prepare("SELECT username FROM users WHERE id = ?").get(userId) as
    | { username: string }
    | undefined;
  const username = user?.username ?? `user ${userId}`;

  const description = `Claim ${property.name} at ${property.address} for ${username}.`;
  await setProposal(db, userId, "claim_property", { propertyId }, description);
  outcome("proposal_created");
  return description;
}

/**
 * Validates releasing `input.pick_id` on behalf of `ctx.userId` WITHOUT
 * deleting anything -- same checks `releaseProperty` would hit. On success,
 * stores a pending proposal and returns its description; on failure,
 * returns a plain explanation and stores nothing.
 */
async function proposeReleaseProperty(ctx: RunToolContext, input: Record<string, unknown> | undefined): Promise<string> {
  const { db, userId } = ctx;
  const pickId = input?.pick_id;
  if (typeof pickId !== "number") {
    return "I need a valid pick_id to propose a release.";
  }

  const pick = await db.prepare("SELECT * FROM picks WHERE id = ?").get(pickId) as PickRow | undefined;
  if (!pick) {
    return `There's no claim with id ${pickId}.`;
  }
  if (pick.cleaner_id !== userId) {
    return "That claim doesn't belong to you, so you can't release it.";
  }

  const property = await db.prepare("SELECT * FROM properties WHERE id = ?").get(pick.property_id) as
    | PropertyRow
    | undefined;
  const propertyName = property?.name ?? `property ${pick.property_id}`;
  const propertyAddress = property?.address ?? "an unknown address";

  const description = `Release ${propertyName} at ${propertyAddress}.`;
  await setProposal(db, userId, "release_property", { pickId }, description);
  return description;
}

/** Joins up to `cap` names, appending a "+N more" suffix past that. */
function formatNameList(names: string[], cap = 10): string {
  if (names.length <= cap) return names.join(", ");
  return `${names.slice(0, cap).join(", ")}, +${names.length - cap} more`;
}

const NO_FILE_MESSAGE = "No file was attached. Attach a CSV and try again.";

/**
 * Parses `ctx.attachedFile` (never model input) as a `username,stars` CSV,
 * matching usernames against the current cleaner list, and stores a
 * `review_batch` proposal describing the parse result. Stores nothing (and
 * explains why) if no file was attached.
 */
async function proposeReviewBatchFromFile(ctx: RunToolContext): Promise<string> {
  if (!ctx.attachedFile) return NO_FILE_MESSAGE;

  const cleaners = await getLeaderboard(ctx.db) as { cleaner_id: number; username: string }[];
  const { items, unknownUsernames } = parseReviewsCsv(ctx.attachedFile.content, cleaners);

  let description = `Submit ${items.length} review(s) from ${ctx.attachedFile.name}.`;
  if (unknownUsernames.length > 0) {
    description += ` Unknown username(s): ${formatNameList(unknownUsernames)}.`;
  }

  await setProposal(ctx.db, ctx.userId, "review_batch", { items }, description);
  return description;
}

/**
 * Parses `ctx.attachedFile` (never model input) as a `username,password`
 * CSV, flagging usernames already taken in the `users` table, and stores a
 * `create_cleaners` proposal describing the parse result. Stores nothing
 * (and explains why) if no file was attached. Does not insert anything --
 * that's `execute_pending_action`'s job.
 */
async function proposeCreateCleanersFromFile(ctx: RunToolContext): Promise<string> {
  if (!ctx.attachedFile) return NO_FILE_MESSAGE;

  const { rows, invalidLines } = parseCleanersCsv(ctx.attachedFile.content);
  const existingUsernames = new Set(
    (await ctx.db.prepare("SELECT username FROM users").all() as { username: string }[]).map((u) =>
      u.username.toLowerCase(),
    ),
  );
  const alreadyTaken = rows
    .filter((r) => existingUsernames.has(r.username.toLowerCase()))
    .map((r) => r.username);

  let description = `Create ${rows.length} cleaner account(s) from ${ctx.attachedFile.name}.`;
  if (alreadyTaken.length > 0) {
    description += ` Already-taken username(s): ${formatNameList(alreadyTaken)}.`;
  }
  if (invalidLines.length > 0) {
    description += ` Skipped ${invalidLines.length} invalid line(s).`;
  }

  const hashedRows = await Promise.all(rows.map(async (row) => ({ username: row.username, passwordHash: await hashPassword(row.password) })));
  await setProposal(ctx.db, ctx.userId, "create_cleaners", { rows: hashedRows }, description);
  return description;
}

/** Splits rows into ones that can be created and names that already exist (in the DB or earlier in `rows`). */
async function splitNewProperties(
  db: ApplicationDatabase,
  rows: { name: string; address: string }[],
): Promise<{ fresh: { name: string; address: string }[]; taken: string[] }> {
  const seen = new Set<string>();
  const fresh: { name: string; address: string }[] = [];
  const taken: string[] = [];
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    if (seen.has(key) || await propertyNameTaken(db, row.name)) {
      taken.push(row.name);
    } else {
      seen.add(key);
      fresh.push(row);
    }
  }
  return { fresh, taken };
}

/**
 * Parses `ctx.attachedFile` (never model input) as a `name,address` CSV and
 * stores a `create_properties` proposal describing the parse result. Stores
 * nothing (and explains why) if no file was attached.
 */
async function proposeCreatePropertiesFromFile(ctx: RunToolContext): Promise<string> {
  if (!ctx.attachedFile) return NO_FILE_MESSAGE;

  const parsed = parsePropertiesCsv(ctx.attachedFile.content);
  const { fresh: rows, taken } = await splitNewProperties(ctx.db, parsed.rows);

  let description = `Create ${rows.length} propert${rows.length === 1 ? "y" : "ies"} from ${ctx.attachedFile.name}.`;
  if (parsed.invalidLines.length > 0) {
    description += ` Skipped ${parsed.invalidLines.length} invalid line(s).`;
  }
  if (taken.length > 0) {
    description += ` Left out, already exist: ${formatNameList(taken)}.`;
  }
  if (rows.length === 0) {
    return description + " Nothing new to create.";
  }

  await setProposal(ctx.db, ctx.userId, "create_properties", { rows }, description);
  return description;
}

/**
 * Stages a single new cleaner account from model-supplied `input.username`/
 * `input.password` -- the same `create_cleaners` proposal shape the
 * file-based tool produces (just one row), so `execute_pending_action`
 * needs no changes to handle either source.
 */
async function proposeCreateCleaner(ctx: RunToolContext, input: Record<string, unknown> | undefined): Promise<string> {
  const username = typeof input?.username === "string" ? input.username.trim() : "";
  const password = typeof input?.password === "string" ? input.password : "";
  if (!username || !password) {
    return "A username and password are both required.";
  }

  const existing = await ctx.db
    .prepare("SELECT 1 FROM users WHERE lower(username) = lower(?)")
    .get(username);
  if (existing) {
    return `The username "${username}" is already taken.`;
  }

  const description = `Create cleaner account "${username}".`;
  await setProposal(ctx.db, ctx.userId, "create_cleaners", { rows: [{ username, passwordHash: await hashPassword(password) }] }, description);
  return description;
}

/**
 * Stages one or more new properties from model-supplied `input.rows` --
 * the same `create_properties` proposal shape the file-based tool
 * produces, so `execute_pending_action` needs no changes to handle either
 * source. Rows missing a name or address are dropped rather than staged
 * half-filled.
 */
async function proposeCreateProperties(ctx: RunToolContext, input: Record<string, unknown> | undefined): Promise<string> {
  const rawRows = Array.isArray(input?.rows) ? input.rows : [];
  const rows = rawRows
    .filter(
      (r): r is { name: string; address: string } =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as Record<string, unknown>).name === "string" &&
        typeof (r as Record<string, unknown>).address === "string",
    )
    .map((r) => ({ name: r.name.trim(), address: r.address.trim() }))
    .filter((r) => r.name.length > 0 && r.address.length > 0);

  if (rows.length === 0) {
    return "No valid name/address rows were given.";
  }

  const { fresh, taken } = await splitNewProperties(ctx.db, rows);
  const takenNote = taken.length > 0 ? ` Left out, already exist: ${formatNameList(taken)}.` : "";
  if (fresh.length === 0) {
    return `Nothing new to create.${takenNote}`;
  }

  const description = `Create ${fresh.length} propert${fresh.length === 1 ? "y" : "ies"}: ${formatNameList(
    fresh.map((r) => r.name),
  )}.${takenNote}`;
  await setProposal(ctx.db, ctx.userId, "create_properties", { rows: fresh }, description);
  return description;
}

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
async function executePendingAction(ctx: RunToolContext, outcome: (value: TraceOutcome) => void): Promise<string> {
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
async function cancelPendingAction(ctx: RunToolContext): Promise<string> {
  const hadProposal = await clearProposal(ctx.db, ctx.userId, ctx.pendingProposalId);
  return hadProposal ? "Cancelled." : "Nothing was pending.";
}

/**
 * Dispatches a tool call by name, scoped strictly to `ctx.role`'s own tool
 * set (never the union of all tools). An admin ctx must never be able to
 * call `get_my_status`, nor a cleaner ctx `get_reviews_summary`, even if a
 * crafted request asks for it directly. `input` is the model's tool-call
 * arguments (unused by the read-only tools, required by the propose_* ones).
 */
export async function runTool(
  name: string,
  ctx: RunToolContext,
  input?: Record<string, unknown>,
): Promise<unknown> {
  return (ctx.telemetry ?? disabledTelemetry).observe("tool", { toolName: name }, async (scope) => {
    scope.recordDemoIO({ input: { tool: name, arguments: input ?? {} } });
    let outcome: TraceOutcome | undefined;
    const result = await dispatchTool(name, { ...ctx, telemetry: scope }, input, (value) => { outcome = value; });
    scope.update({ status: name === "search_manuals" ? (result as { status: string }).status : "completed", ...(outcome ? { outcome } : {}) });
    scope.recordDemoIO({ output: result });
    return result;
  });
}

async function dispatchTool(name: string, ctx: RunToolContext, input: Record<string, unknown> | undefined,
  outcome: (value: TraceOutcome) => void): Promise<unknown> {
  const allowed = TOOLS_FOR_ROLE[ctx.role];
  if (!allowed.some((tool) => tool.name === name)) {
    throw new Error(`Tool "${name}" is not available for role "${ctx.role}"`);
  }

  switch (name) {
    case "get_my_status":
      {
        const status = await getMyStatus(ctx.db, ctx.userId);
        return status ? { ...status, active_review_count: await activeReviewCount(ctx.db, ctx.userId) } : undefined;
      }
    case "get_leaderboard":
      {
        const rows = await getLeaderboard(ctx.db);
        const counts = await ctx.db.prepare(`SELECT cleaner_id, count(*) AS count FROM reviews r
          WHERE period = (SELECT max(period) FROM reviews latest WHERE latest.cleaner_id = r.cleaner_id)
          GROUP BY cleaner_id`).all() as { cleaner_id: number; count: number }[];
        const byCleaner = new Map(counts.map((row) => [row.cleaner_id, row.count]));
        return rows.map((row) => ({ ...row, active_review_count: byCleaner.get(row.cleaner_id) ?? 0 }));
      }
    case "search_manuals":
      if (Object.keys(input ?? {}).some((key) => key !== "query") ||
          typeof input?.query !== "string" || !input.query.trim() || input.query.trim().length > 500) {
        return { status: "invalid_input", message: "Search shared cleaner SOPs with a query of 1-500 characters only.", chunks: [] };
      }
      return searchManuals(ctx, { query: input.query });
    case "get_properties":
      return getPropertiesList(ctx.db);
    case "get_reviews_summary":
      return getReviewsSummary(ctx.db);
    case "propose_claim_property":
      return proposeClaimProperty(ctx, input, outcome);
    case "propose_release_property":
      return proposeReleaseProperty(ctx, input);
    case "propose_review_batch_from_file":
      return proposeReviewBatchFromFile(ctx);
    case "propose_create_cleaners_from_file":
      return proposeCreateCleanersFromFile(ctx);
    case "propose_create_properties_from_file":
      return proposeCreatePropertiesFromFile(ctx);
    case "propose_create_cleaner":
      return proposeCreateCleaner(ctx, input);
    case "propose_create_properties":
      return proposeCreateProperties(ctx, input);
    case "execute_pending_action":
      return executePendingAction(ctx, outcome);
    case "cancel_pending_action":
      return cancelPendingAction(ctx);
    default:
      // Unreachable: `allowed.some(...)` above already validated `name`
      // against this role's tool set.
      throw new Error(`Unknown tool "${name}"`);
  }
}
