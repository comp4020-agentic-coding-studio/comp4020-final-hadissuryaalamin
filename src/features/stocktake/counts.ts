// Count business operations (task T11). Handlers only validate and translate;
// these functions own the rules from design §5–§6 and contracts §3.2. Every
// mutation runs under the shared Stocktake advisory lock, writes one permanent
// event in the same transaction and emits the matching audit line after commit.
// Reads recompute the preview with the same pure functions that submission will
// use; no response field is calculated twice.

import { actorLabel, audit } from "../../audit.ts";
import type { PoolClient } from "pg";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { appliedHighToPct, calculateLine } from "./calculation.ts";
import { StocktakeError } from "./errors.ts";
import { changeDetail, recordEvent } from "./events.ts";
import { readCountPhotos } from "./images.ts";
import { buildRequestsForCount } from "./requests.ts";
import {
  coverPctForDate,
  followUpAfterCount,
  dueItems,
  isOrderDay,
  nextOrderDay,
  stocktakeDate,
} from "./schedule.ts";
import { withStocktakeTransaction } from "./transaction.ts";
import {
  authorizeActor,
  COUNT_AREAS,
  type AddLineInput,
  type Area,
  type Count,
  type CountLine,
  type Frequency,
  type HighTo,
  type ItemSummary,
  type LineConfirmInput,
  type LineResponse,
  type LineSaveInput,
  type Person,
  type StocktakeActor,
  type SubmitResult,
  type TodayResponse,
} from "./types.ts";

/** The two adapters expose different overload sets for `query`; this narrow
 * shape lets the read helpers accept either one without a second SQL path. */
type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

type CountRow = {
  id: number;
  count_date: string;
  kind: Count["kind"];
  status: Count["status"];
  started_by: number;
  started_username: string;
  started_at: string;
  submitted_by: number | null;
  submitted_username: string | null;
  submitted_at: string | null;
};

type LineRow = {
  item_id: number;
  name: string;
  category_name: string;
  count_unit: string;
  image_id: number | null;
  due_reason: CountLine["due_reason"];
  shelf: number | null;
  storage: number | null;
  confirmed: boolean;
  from_last_count: boolean;
  revision: number;
  counted_by: number | null;
  counted_username: string | null;
  counted_at: string | null;
  par: number | null;
  item_high_to_pct: number;
  supplier_id: number | null;
  supplier_name: string | null;
  supplier_active: boolean | null;
  cover_day: number | null;
  cover_pct: number | null;
  incoming: number;
  stored_par: number | null;
  stored_high_to_pct: number | null;
  stored_cover_pct: number | null;
  stored_effective_par: number | null;
  stored_incoming: number | null;
  stored_shortage: number | null;
};

type OpenCountRow = { id: number };
type SettingsRow = { high_to_on: boolean; high_to_since: string | null };
type DueCandidateRow = {
  item_id: number;
  active: boolean;
  count_frequency: Frequency;
  follow_up_since: string | null;
  order_days: number[] | null;
  last_counted_on: string | null;
};

async function rows<T extends Record<string, unknown>>(
  source: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const result = await source.query(text, values);
  return result.rows as T[];
}

/** Audit lines carry who and what, never private quantities. */
async function writeAudit(
  db: PostgresDatabase,
  actor: StocktakeActor,
  action: string,
  detail: string,
): Promise<void> {
  if (actor.userId === null) return;
  const label = await actorLabel(db, actor.userId);
  audit({
    ...label,
    via: actor.via === "slack" ? "slack" : "web",
    action,
    outcome: "ok",
    detail,
  });
}

function person(userId: number, username: string | null): Person {
  return { user_id: userId, username: username ?? `user#${userId}` };
}

async function readHighTo(source: Queryable): Promise<HighTo> {
  const row = (await rows<SettingsRow>(
    source,
    "SELECT high_to_on, high_to_since FROM staycrew.stocktake_settings WHERE id = 1",
  ))[0];
  return row ? { on: row.high_to_on, since: row.high_to_since } : { on: false, since: null };
}

function toCountLine(row: LineRow, countDate: string, highToOn: boolean): CountLine {
  const supplierActive = row.supplier_id !== null && row.supplier_active === true;
  const supplierName = supplierActive ? row.supplier_name : null;
  // A submitted count keeps the numbers it was submitted with (T20). The
  // snapshot columns are written by submitCount; an open count has none.
  if (row.stored_cover_pct !== null) {
    const onHand = row.shelf === null || row.storage === null ? null : row.shelf + row.storage;
    const shortage = row.stored_shortage;
    return {
      item_id: row.item_id,
      name: row.name,
      category: row.category_name,
      count_unit: row.count_unit,
      image_id: row.image_id,
      supplier_name: supplierName,
      due_reason: row.due_reason,
      shelf: row.shelf,
      storage: row.storage,
      confirmed: row.confirmed,
      from_last_count: row.from_last_count,
      revision: Number(row.revision),
      counted_by: row.counted_by === null ? null : person(row.counted_by, row.counted_username),
      counted_at: row.counted_at,
      on_hand: onHand,
      incoming: Number(row.stored_incoming ?? 0),
      par: row.stored_par,
      high_to_pct: Number(row.stored_high_to_pct ?? 0),
      cover_pct: Number(row.stored_cover_pct),
      effective_par: row.stored_effective_par,
      preview_order: shortage,
      result: shortage === null || shortage === 0 ? 'ok' : supplierActive ? 'order' : 'no_supplier',
      no_par: row.stored_par === null,
    };
  }
  const coverPct = supplierActive
    ? coverPctForDate(
      { cover_day: row.cover_day, cover_pct: Number(row.cover_pct ?? 0) },
      countDate,
    )
    : 0;
  const calculation = calculateLine({
    par: row.par,
    highToPct: Number(row.item_high_to_pct),
    highToOn,
    coverPct,
    shelf: row.shelf,
    storage: row.storage,
    incoming: Number(row.incoming),
    hasSupplier: supplierActive,
  });
  return {
    item_id: row.item_id,
    name: row.name,
    category: row.category_name,
    count_unit: row.count_unit,
    image_id: row.image_id,
    supplier_name: supplierName,
    due_reason: row.due_reason,
    shelf: row.shelf,
    storage: row.storage,
    confirmed: row.confirmed,
    from_last_count: row.from_last_count,
    revision: Number(row.revision),
    counted_by: row.counted_by === null ? null : person(row.counted_by, row.counted_username),
    counted_at: row.counted_at,
    on_hand: calculation.on_hand,
    incoming: Number(row.incoming),
    par: row.par,
    high_to_pct: appliedHighToPct(highToOn, Number(row.item_high_to_pct)),
    cover_pct: calculation.cover_pct,
    effective_par: calculation.effective_par,
    preview_order: calculation.preview_order,
    result: calculation.result,
    no_par: calculation.no_par,
  };
}

async function readLines(
  source: Queryable,
  countId: number,
  countDate: string,
  highToOn: boolean,
  itemId?: number,
): Promise<CountLine[]> {
  const itemFilter = itemId === undefined ? "" : "AND cl.item_id = $2";
  const values: unknown[] = itemId === undefined ? [countId] : [countId, itemId];
  const result = await rows<LineRow>(
    source,
    `SELECT cl.item_id,
            i.name,
            cat.name AS category_name,
            i.count_unit,
            i.image_id,
            cl.due_reason,
            cl.shelf,
            cl.storage,
            cl.confirmed,
            (NOT cl.confirmed AND cl.counted_by IS NULL AND EXISTS (
              SELECT 1
              FROM staycrew.stocktake_count_lines previous
              JOIN staycrew.stocktake_counts previous_count ON previous_count.id = previous.count_id
              WHERE previous.item_id = cl.item_id AND previous_count.status = 'submitted'
            )) AS from_last_count,
            cl.revision,
            cl.counted_by,
            counted.username AS counted_username,
            cl.counted_at,
            cl.par AS stored_par,
            cl.high_to_pct AS stored_high_to_pct,
            cl.cover_pct AS stored_cover_pct,
            cl.effective_par AS stored_effective_par,
            cl.incoming AS stored_incoming,
            cl.shortage AS stored_shortage,
            i.par,
            i.high_to_pct AS item_high_to_pct,
            i.supplier_id,
            supplier.name AS supplier_name,
            supplier.active AS supplier_active,
            supplier.cover_day,
            supplier.cover_pct,
            COALESCE(incoming.total, 0) AS incoming
     FROM staycrew.stocktake_count_lines cl
     JOIN staycrew.stocktake_items i ON i.id = cl.item_id
     JOIN staycrew.stocktake_categories cat ON cat.id = i.category_id
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = i.supplier_id
     LEFT JOIN staycrew.users counted ON counted.id = cl.counted_by
     LEFT JOIN LATERAL (
       SELECT COALESCE(sum(COALESCE(rl.confirmed, rl.requested)), 0) AS total
       FROM staycrew.stocktake_request_lines rl
       JOIN staycrew.stocktake_requests r ON r.id = rl.request_id
       WHERE rl.item_id = cl.item_id
         AND r.status = 'incoming'
         AND rl.drop_reason IS NULL
         AND rl.received IS NULL
     ) incoming ON true
     WHERE cl.count_id = $1 ${itemFilter}
     ORDER BY lower(cat.name), lower(i.name), i.id`,
    values,
  );
  return result.map((row) => toCountLine(row, countDate, highToOn));
}

async function readCount(source: Queryable, countId: number): Promise<Count> {
  const row = (await rows<CountRow>(
    source,
    `SELECT c.id, c.count_date::text AS count_date, c.kind, c.status,
            c.started_by, started.username AS started_username, c.started_at,
            c.submitted_by, submitted.username AS submitted_username, c.submitted_at
     FROM staycrew.stocktake_counts c
     JOIN staycrew.users started ON started.id = c.started_by
     LEFT JOIN staycrew.users submitted ON submitted.id = c.submitted_by
     WHERE c.id = $1`,
    [countId],
  ))[0];
  if (!row) throw new StocktakeError("not_found");
  const highTo = await readHighTo(source);
  return {
    id: row.id,
    count_date: row.count_date,
    kind: row.kind,
    status: row.status,
    started_by: person(row.started_by, row.started_username),
    started_at: row.started_at,
    submitted_by: row.submitted_by === null ? null : person(row.submitted_by, row.submitted_username),
    submitted_at: row.submitted_at,
    high_to_on: highTo.on,
    lines: await readLines(source, row.id, row.count_date, highTo.on),
    photos: await readCountPhotos(source, row.id),
  };
}

async function readLine(
  source: Queryable,
  countId: number,
  countDate: string,
  itemId: number,
): Promise<LineResponse> {
  const highTo = await readHighTo(source);
  const line = (await readLines(source, countId, countDate, highTo.on, itemId))[0];
  if (!line) throw new StocktakeError("not_found");
  return { line };
}

async function readCurrentLine(
  source: Queryable,
  countId: number,
  countDate: string,
  itemId: number,
): Promise<CountLine | undefined> {
  const highTo = await readHighTo(source);
  return (await readLines(source, countId, countDate, highTo.on, itemId))[0];
}

async function findOpenCount(source: Queryable): Promise<OpenCountRow | undefined> {
  return (await rows<OpenCountRow>(
    source,
    "SELECT id FROM staycrew.stocktake_counts WHERE status = 'open' ORDER BY id LIMIT 1",
  ))[0];
}

async function loadDueCandidates(source: Queryable): Promise<DueCandidateRow[]> {
  return rows<DueCandidateRow>(
    source,
    `SELECT i.id AS item_id,
            i.active,
            i.count_frequency,
            i.follow_up_since::text AS follow_up_since,
            CASE WHEN supplier.id IS NOT NULL AND supplier.active THEN supplier.order_days::int[] ELSE NULL END AS order_days,
            (SELECT max(previous_count.count_date)::text
             FROM staycrew.stocktake_count_lines previous
             JOIN staycrew.stocktake_counts previous_count ON previous_count.id = previous.count_id
             WHERE previous.item_id = i.id AND previous_count.status = 'submitted') AS last_counted_on
     FROM staycrew.stocktake_items i
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = i.supplier_id
     ORDER BY i.id`,
  );
}

async function countDueItems(source: Queryable, date: string): Promise<number> {
  return dueItems(await loadDueCandidates(source), date).length;
}

/** Last submitted quantity plus receipts recorded after that count was
 * submitted. Receipts are added to storage because a delivery is never split
 * between shelf and storage (PRD §15, design §6). */
async function prefillForItems(
  source: Queryable,
  itemIds: readonly number[],
): Promise<Map<number, { shelf: number | null; storage: number | null; from_last_count: boolean }>> {
  const prefill = new Map<number, { shelf: number | null; storage: number | null; from_last_count: boolean }>();
  if (itemIds.length === 0) return prefill;
  const result = await rows<{
    item_id: number;
    shelf: number | null;
    storage: number | null;
    received_after: number;
  }>(
    source,
    `WITH last AS (
       SELECT DISTINCT ON (cl.item_id)
         cl.item_id, cl.shelf, cl.storage, c.submitted_at
       FROM staycrew.stocktake_count_lines cl
       JOIN staycrew.stocktake_counts c ON c.id = cl.count_id
       WHERE cl.item_id = ANY($1::bigint[]) AND c.status = 'submitted'
       ORDER BY cl.item_id, c.count_date DESC, c.submitted_at DESC NULLS LAST, c.id DESC
     )
     SELECT last.item_id,
            last.shelf,
            last.storage,
            COALESCE((
              SELECT sum(rl.received)
              FROM staycrew.stocktake_request_lines rl
              WHERE rl.item_id = last.item_id
                AND rl.received IS NOT NULL
                AND rl.received_at IS NOT NULL
                AND last.submitted_at IS NOT NULL
                AND rl.received_at > last.submitted_at
            ), 0) AS received_after
     FROM last`,
    [itemIds],
  );
  for (const row of result) {
    prefill.set(row.item_id, {
      shelf: row.shelf === null ? null : Number(row.shelf),
      storage: row.storage === null ? null : Number(row.storage) + Number(row.received_after),
      from_last_count: true,
    });
  }
  return prefill;
}

async function insertLines(
  client: PoolClient,
  countId: number,
  lines: readonly {
    item_id: number;
    due_reason: "scheduled" | "follow_up" | "added";
    shelf: number | null;
    storage: number | null;
  }[],
): Promise<void> {
  if (lines.length === 0) return;
  await client.query(
    `INSERT INTO staycrew.stocktake_count_lines (count_id, item_id, due_reason, shelf, storage, confirmed)
     SELECT $1::bigint, item_id, due_reason, shelf, storage, false
     FROM unnest($2::bigint[], $3::text[], $4::bigint[], $5::bigint[])
       AS source(item_id, due_reason, shelf, storage)`,
    [
      countId,
      lines.map((line) => line.item_id),
      lines.map((line) => line.due_reason),
      lines.map((line) => line.shelf),
      lines.map((line) => line.storage),
    ],
  );
}

async function requireOpenCountForWrite(
  client: PoolClient,
  countId: number,
): Promise<{ count_date: string }> {
  const row = (await rows<{ count_date: string; status: Count["status"] }>(
    client,
    "SELECT count_date::text AS count_date, status FROM staycrew.stocktake_counts WHERE id = $1",
    [countId],
  ))[0];
  if (!row) throw new StocktakeError("not_found");
  if (row.status === "submitted") throw new StocktakeError("count_submitted");
  if (row.status === "discarded") throw new StocktakeError("count_discarded");
  return { count_date: row.count_date };
}

export async function listToday(db: PostgresDatabase, actor: StocktakeActor): Promise<TodayResponse> {
  authorizeActor(actor, ["storekeeper"]);
  const date = stocktakeDate();
  const [highTo, openCount, undelivered, addable, hasSubmittedRegular] = await Promise.all([
    readHighTo(db),
    findOpenCount(db),
    rows<{ request_id: number; po_number: string; supplier_name: string }>(
      db,
      `SELECT r.id AS request_id, r.po_number, supplier.name AS supplier_name
       FROM staycrew.stocktake_requests r
       JOIN staycrew.stocktake_suppliers supplier ON supplier.id = r.supplier_id
       WHERE r.status = 'incoming'
       ORDER BY r.created_at, r.id`,
    ),
    rows<ItemSummary>(
      db,
      `SELECT i.id AS item_id, i.name, cat.name AS category, i.count_unit, i.image_id
       FROM staycrew.stocktake_items i
       JOIN staycrew.stocktake_categories cat ON cat.id = i.category_id
       WHERE i.active AND NOT EXISTS (
         SELECT 1
         FROM staycrew.stocktake_count_lines cl
         JOIN staycrew.stocktake_counts c ON c.id = cl.count_id
         WHERE c.status = 'open' AND cl.item_id = i.id
       )
       ORDER BY lower(cat.name), lower(i.name), i.id`,
    ),
    rows<{ id: number }>(
      db,
      `SELECT id FROM staycrew.stocktake_counts
       WHERE count_date = $1 AND kind = 'regular' AND status = 'submitted'
       LIMIT 1`,
      [date],
    ),
  ]);

  const nextKind: TodayResponse["next_kind"] = hasSubmittedRegular.length > 0 ? "correction" : "regular";
  const dueCount = nextKind === "correction" ? 0 : await countDueItems(db, date);
  return {
    date,
    is_order_day: isOrderDay(null, date),
    next_order_day: nextOrderDay(null, date),
    due_count: dueCount,
    next_kind: nextKind,
    open_count: openCount ? await readCount(db, openCount.id) : null,
    high_to: highTo,
    undelivered,
    addable_items: addable,
  };
}

export async function startCount(
  db: PostgresDatabase,
  actor: StocktakeActor,
): Promise<{ count: Count; created: boolean }> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const date = stocktakeDate();
    const open = await findOpenCount(client);
    if (open) return { count: await readCount(client, open.id), created: false };

    const submittedRegular = await rows<{ id: number }>(
      client,
      `SELECT id FROM staycrew.stocktake_counts
       WHERE count_date = $1 AND kind = 'regular' AND status = 'submitted'
       LIMIT 1`,
      [date],
    );
    const kind: Count["kind"] = submittedRegular.length > 0 ? "correction" : "regular";
    const inserted = (await rows<{ id: number }>(
      client,
      `INSERT INTO staycrew.stocktake_counts (count_date, kind, status, started_by)
       VALUES ($1, $2, 'open', $3)
       RETURNING id`,
      [date, kind, actor.userId],
    ))[0];

    if (kind === "regular") {
      const due = dueItems(await loadDueCandidates(client), date);
      const prefill = await prefillForItems(client, due.map((item) => item.item_id));
      const lines = due.map((item) => {
        const values = prefill.get(item.item_id);
        return {
          item_id: item.item_id,
          due_reason: item.due_reason,
          shelf: values?.shelf ?? null,
          storage: values?.storage ?? null,
        };
      });
      await insertLines(client, inserted.id, lines);
    }

    await recordEvent(client, actor, {
      action: "start-count",
      entityType: "count",
      entityId: inserted.id,
      detail: changeDetail(null, { count_date: date, kind }),
    });
    return { count: await readCount(client, inserted.id), created: true };
  });
  if (outcome.created) await writeAudit(db, actor, "start-count", `count #${outcome.count.id}`);
  return outcome;
}

export async function getCount(
  db: PostgresDatabase,
  countId: number,
  actor: StocktakeActor,
): Promise<Count> {
  authorizeActor(actor, ["admin", "storekeeper", "purchasing"]);
  return readCount(db, countId);
}

export async function saveLine(
  db: PostgresDatabase,
  countId: number,
  itemId: number,
  input: LineSaveInput,
  actor: StocktakeActor,
): Promise<LineResponse> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const { count_date } = await requireOpenCountForWrite(client, countId);
    const current = await readCurrentLine(client, countId, count_date, itemId);
    if (!current) throw new StocktakeError("not_found");
    if (current.revision !== input.revision) {
      throw new StocktakeError("line_changed", { line: current });
    }
    const confirmed = input.shelf !== null && input.storage !== null;
    if (current.shelf === input.shelf && current.storage === input.storage && current.confirmed === confirmed) {
      return { response: { line: current }, changed: false };
    }
    await client.query(
      `UPDATE staycrew.stocktake_count_lines
       SET shelf = $3, storage = $4, confirmed = $5,
           revision = nextval('staycrew.stocktake_count_line_revision_seq'),
           counted_by = $6, counted_at = clock_timestamp()
       WHERE count_id = $1 AND item_id = $2`,
      [countId, itemId, input.shelf, input.storage, confirmed, actor.userId],
    );
    await recordEvent(client, actor, {
      action: "save-line",
      entityType: "count",
      entityId: countId,
      detail: changeDetail(
        { shelf: current.shelf, storage: current.storage, confirmed: current.confirmed },
        { shelf: input.shelf, storage: input.storage, confirmed },
        undefined,
        { item_id: itemId },
      ),
    });
    return { response: await readLine(client, countId, count_date, itemId), changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "save-line", `count #${countId} item #${itemId}`);
  return outcome.response;
}

export async function confirmLine(
  db: PostgresDatabase,
  countId: number,
  itemId: number,
  input: LineConfirmInput,
  actor: StocktakeActor,
): Promise<LineResponse> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const { count_date } = await requireOpenCountForWrite(client, countId);
    const current = await readCurrentLine(client, countId, count_date, itemId);
    if (!current) throw new StocktakeError("not_found");
    if (current.revision !== input.revision) {
      throw new StocktakeError("line_changed", { line: current });
    }
    if (current.shelf === null || current.storage === null) {
      const fields = [
        ...(current.shelf === null ? [{ field: "shelf", message: "Enter shelf before confirming." }] : []),
        ...(current.storage === null ? [{ field: "storage", message: "Enter storage before confirming." }] : []),
      ];
      throw new StocktakeError("invalid_input", { fields });
    }
    if (current.confirmed) {
      return { response: { line: current }, changed: false };
    }
    await client.query(
      `UPDATE staycrew.stocktake_count_lines
       SET confirmed = true,
           revision = nextval('staycrew.stocktake_count_line_revision_seq'),
           counted_by = $3, counted_at = clock_timestamp()
       WHERE count_id = $1 AND item_id = $2`,
      [countId, itemId, actor.userId],
    );
    await recordEvent(client, actor, {
      action: "confirm-line",
      entityType: "count",
      entityId: countId,
      detail: changeDetail(
        { confirmed: false },
        { confirmed: true, shelf: current.shelf, storage: current.storage },
        undefined,
        { item_id: itemId },
      ),
    });
    return { response: await readLine(client, countId, count_date, itemId), changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "confirm-line", `count #${countId} item #${itemId}`);
  return outcome.response;
}

export async function addLine(
  db: PostgresDatabase,
  countId: number,
  input: AddLineInput,
  actor: StocktakeActor,
): Promise<LineResponse & { created: boolean }> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const { count_date } = await requireOpenCountForWrite(client, countId);
    const existing = await readCurrentLine(client, countId, count_date, input.item_id);
    if (existing) return { response: { line: existing }, created: false };
    const item = (await rows<{ active: boolean }>(
      client,
      "SELECT active FROM staycrew.stocktake_items WHERE id = $1",
      [input.item_id],
    ))[0];
    if (!item) throw new StocktakeError("not_found");
    if (!item.active) {
      throw new StocktakeError("invalid_input", {
        fields: [{ field: "item_id", message: "Choose an active item." }],
      });
    }
    const prefill = await prefillForItems(client, [input.item_id]);
    const values = prefill.get(input.item_id);
    await insertLines(client, countId, [{
      item_id: input.item_id,
      due_reason: "added",
      shelf: values?.shelf ?? null,
      storage: values?.storage ?? null,
    }]);
    await recordEvent(client, actor, {
      action: "add-line",
      entityType: "count",
      entityId: countId,
      detail: changeDetail(null, { item_id: input.item_id, due_reason: "added" }),
    });
    return { response: await readLine(client, countId, count_date, input.item_id), created: true };
  });
  if (outcome.created) await writeAudit(db, actor, "add-line", `count #${countId} item #${input.item_id}`);
  return { ...outcome.response, created: outcome.created };
}

/** Only an open correction, or an open regular count with no lines left, may be
 * discarded (design §6). The count becomes discarded, its photos are removed
 * and nothing else changes. */
export async function discardCount(
  db: PostgresDatabase,
  countId: number,
  actor: StocktakeActor,
): Promise<Count> {
  authorizeActor(actor, ["storekeeper"]);
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const row = (await rows<{ kind: Count["kind"]; status: Count["status"] }>(
      client,
      "SELECT kind, status FROM staycrew.stocktake_counts WHERE id = $1",
      [countId],
    ))[0];
    if (!row) throw new StocktakeError("not_found");
    if (row.status === "submitted") throw new StocktakeError("count_submitted");
    if (row.status === "discarded") throw new StocktakeError("count_discarded");
    if (row.kind === "regular") {
      const lines = (await rows<{ count: number }>(
        client,
        "SELECT count(*) AS count FROM staycrew.stocktake_count_lines WHERE count_id = $1",
        [countId],
      ))[0];
      if (Number(lines.count) > 0) throw new StocktakeError("cannot_discard");
    }
    await client.query(
      "UPDATE staycrew.stocktake_counts SET status = 'discarded' WHERE id = $1",
      [countId],
    );
    await client.query(
      `UPDATE staycrew.stocktake_images
       SET deleted_at = clock_timestamp()
       WHERE kind = 'count_area' AND count_id = $1 AND deleted_at IS NULL`,
      [countId],
    );
    await recordEvent(client, actor, {
      action: "discard-count",
      entityType: "count",
      entityId: countId,
      detail: changeDetail({ status: "open" }, { status: "discarded" }),
    });
    return readCount(client, countId);
  });
  await writeAudit(db, actor, "discard-count", `count #${countId}`);
  return outcome;
}

type FollowUpRow = {
  item_id: number;
  follow_up_since: string | null;
  order_days: number[] | null;
};

/** The item current follow-up flag and effective supplier order days, read
 * once for the whole count so submission can apply design section 6 step 3. */
async function readFollowUpState(
  source: Queryable,
  itemIds: readonly number[],
): Promise<Map<number, FollowUpRow>> {
  const state = new Map<number, FollowUpRow>();
  if (itemIds.length === 0) return state;
  const result = await rows<FollowUpRow>(
    source,
    `SELECT i.id AS item_id,
            i.follow_up_since::text AS follow_up_since,
            CASE WHEN supplier.id IS NOT NULL AND supplier.active
                 THEN supplier.order_days::int[] ELSE NULL END AS order_days
     FROM staycrew.stocktake_items i
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = i.supplier_id
     WHERE i.id = ANY($1::bigint[])`,
    [itemIds],
  );
  for (const row of result) state.set(row.item_id, row);
  return state;
}

/** Submit a complete count (task T16, design section 6). Readiness, line
 * snapshots, follow-up flags, request rebuilding and the saved response all
 * happen in one transaction. A retry returns the stored result unchanged. */
export async function submitCount(
  db: PostgresDatabase,
  countId: number,
  actor: StocktakeActor,
): Promise<SubmitResult> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const row = (await rows<{
      count_date: string;
      kind: Count["kind"];
      status: Count["status"];
      result: SubmitResult | null;
    }>(
      client,
      `SELECT count_date::text AS count_date, kind, status, result
       FROM staycrew.stocktake_counts WHERE id = $1 FOR UPDATE`,
      [countId],
    ))[0];
    if (!row) throw new StocktakeError("not_found");
    if (row.status === "submitted") return { result: row.result as SubmitResult, changed: false };
    if (row.status === "discarded") throw new StocktakeError("count_discarded");

    const highTo = await readHighTo(client);
    const lines = await readLines(client, countId, row.count_date, highTo.on);
    if (lines.length === 0) throw new StocktakeError("count_empty");

    const missingItems = lines
      .filter((line) => !line.confirmed)
      .map((line) => ({ item_id: line.item_id, name: line.name }));
    const photos = await readCountPhotos(client, countId);
    const covered = new Set(
      photos.filter((photo) => photo.image_id !== null).map((photo) => photo.area),
    );
    const missingAreas = row.kind === "correction"
      ? []
      : COUNT_AREAS.filter((area) => !covered.has(area));
    if (missingItems.length > 0 || missingAreas.length > 0) {
      throw new StocktakeError("count_incomplete", {
        missing_items: missingItems,
        missing_areas: missingAreas,
      });
    }

    await client.query(
      `UPDATE staycrew.stocktake_count_lines cl
       SET par = source.par,
           high_to_pct = source.high_to_pct,
           cover_pct = source.cover_pct,
           effective_par = source.effective_par,
           incoming = source.incoming,
           shortage = source.shortage
       FROM unnest($2::bigint[], $3::int[], $4::int[], $5::int[], $6::bigint[], $7::bigint[], $8::bigint[])
         AS source(item_id, par, high_to_pct, cover_pct, effective_par, incoming, shortage)
       WHERE cl.count_id = $1 AND cl.item_id = source.item_id`,
      [
        countId,
        lines.map((line) => line.item_id),
        lines.map((line) => line.par),
        lines.map((line) => line.high_to_pct),
        lines.map((line) => line.cover_pct),
        lines.map((line) => line.effective_par),
        lines.map((line) => line.incoming),
        lines.map((line) => line.preview_order),
      ],
    );

    const followUp = await readFollowUpState(client, lines.map((line) => line.item_id));
    const changedFollowUp: { item_id: number; follow_up_since: string | null }[] = [];
    for (const line of lines) {
      const state = followUp.get(line.item_id);
      if (!state) continue;
      const orderDay = isOrderDay(state.order_days, row.count_date);
      let next = followUpAfterCount(state.follow_up_since, row.count_date, orderDay);
      if (next === null && !orderDay && (line.preview_order ?? 0) > 0) next = row.count_date;
      if (next !== state.follow_up_since) {
        changedFollowUp.push({ item_id: line.item_id, follow_up_since: next });
      }
    }
    if (changedFollowUp.length > 0) {
      await client.query(
        `UPDATE staycrew.stocktake_items i
         SET follow_up_since = source.follow_up_since
         FROM unnest($1::bigint[], $2::date[]) AS source(item_id, follow_up_since)
         WHERE i.id = source.item_id`,
        [
          changedFollowUp.map((item) => item.item_id),
          changedFollowUp.map((item) => item.follow_up_since),
        ],
      );
    }

    const built = await buildRequestsForCount(client, countId);
    const submittedAt = (await rows<{ submitted_at: string }>(
      client,
      `UPDATE staycrew.stocktake_counts
       SET status = 'submitted', submitted_by = $2, submitted_at = clock_timestamp()
       WHERE id = $1
       RETURNING submitted_at`,
      [countId, actor.userId],
    ))[0].submitted_at;
    const result: SubmitResult = {
      count_id: countId,
      count_date: row.count_date,
      submitted_at: submittedAt,
      requests: built.requests,
      waiting: built.waiting,
    };
    await client.query(
      "UPDATE staycrew.stocktake_counts SET result = $2 WHERE id = $1",
      [countId, JSON.stringify(result)],
    );
    await recordEvent(client, actor, {
      action: "submit-count",
      entityType: "count",
      entityId: countId,
      detail: changeDetail(
        { status: "open" },
        { status: "submitted", request_ids: built.requests.map((request) => request.request_id) },
      ),
    });
    return { result, changed: true };
  });
  if (outcome.changed) await writeAudit(db, actor, "submit-count", `count #${countId}`);
  return outcome.result;
}
