import { hashPassword } from "../../auth/password.ts";
import { getLeaderboard } from "../../features/preferred-property/cleaners/index.ts";
import type { CleanerRow, PickRow, PropertyRow } from "../../db/types.ts";
import { capForRank } from "../../features/preferred-property/ranking/index.ts";
import { parseCleanersCsv, parsePropertiesCsv, parseReviewsCsv } from "../csv.ts";
import { setProposal } from "../proposal-store.ts";
import { type TraceOutcome } from "../telemetry.ts";

import type { RunToolContext } from "./context.ts";
import { formatNameList, NO_FILE_MESSAGE, splitNewProperties } from "./shared.ts";

/**
 * Validates a claim for `ctx.userId` on `input.property_id` WITHOUT writing
 * anything -- same checks `claimProperty` would hit, in
 * the same order, re-read here rather than imported so this never performs
 * the write `claimProperty` does. On success, stores a pending proposal
 * (see ../proposals.ts) and returns the same human-readable description the
 * model should relay back to the user asking for confirmation. On any
 * failure, returns a plain explanation and stores nothing.
 */
export async function proposeClaimProperty(ctx: RunToolContext, input: Record<string, unknown> | undefined,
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
export async function proposeReleaseProperty(ctx: RunToolContext, input: Record<string, unknown> | undefined): Promise<string> {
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

/**
 * Parses `ctx.attachedFile` (never model input) as a `username,stars` CSV,
 * matching usernames against the current cleaner list, and stores a
 * `review_batch` proposal describing the parse result. Stores nothing (and
 * explains why) if no file was attached.
 */
export async function proposeReviewBatchFromFile(ctx: RunToolContext): Promise<string> {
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
export async function proposeCreateCleanersFromFile(ctx: RunToolContext): Promise<string> {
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

/**
 * Parses `ctx.attachedFile` (never model input) as a `name,address` CSV and
 * stores a `create_properties` proposal describing the parse result. Stores
 * nothing (and explains why) if no file was attached.
 */
export async function proposeCreatePropertiesFromFile(ctx: RunToolContext): Promise<string> {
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
export async function proposeCreateCleaner(ctx: RunToolContext, input: Record<string, unknown> | undefined): Promise<string> {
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
export async function proposeCreateProperties(ctx: RunToolContext, input: Record<string, unknown> | undefined): Promise<string> {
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
