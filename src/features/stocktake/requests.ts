import { actorLabel, audit } from "../../audit.ts";
import type { PoolClient } from "pg";
import type { PostgresDatabase } from "../../db/postgres.ts";
import { invalidInputError, StocktakeError } from "./errors.ts";
import { changeDetail, recordEvent } from "./events.ts";
import { isOrderDay, nextOrderDay, stocktakeDate } from "./schedule.ts";
import { withStocktakeTransaction } from "./transaction.ts";
import { authorizeActor, type AdjustInput, type ApproveInput, type Person, type ReceiveInput, type RequestDetail, type RequestLine, type RequestStatus, type StocktakeActor, type SubmitResult } from "./types.ts";

type Queryable = {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

type CountRow = { id: number; count_date: string };

type CountLineRow = {
  item_id: number;
  name: string;
  count_unit: string;
  price: number | null;
  follow_up_since: string | null;
  item_supplier_id: number | null;
  supplier_name: string | null;
  order_days: number[] | null;
  shelf: number | null;
  storage: number | null;
  incoming: number | null;
  par: number | null;
  high_to_pct: number | null;
  cover_pct: number | null;
  effective_par: number | null;
  shortage: number | null;
};

type PendingRequestRow = {
  id: number;
  supplier_id: number | null;
  po_number: string | null;
  supplier_name: string | null;
};

type PendingLineRow = {
  request_id: number;
  item_id: number;
  requested: number;
  name: string;
  count_unit: string;
  price: number | null;
  source_count_id: number;
  shelf: number;
  storage: number;
  incoming: number;
  par: number;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number;
};

type NewLine = {
  item_id: number;
  requested: number;
  name: string;
  count_unit: string;
  price: number | null;
  source_count_id: number;
  shelf: number;
  storage: number;
  incoming: number;
  par: number;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number;
};

export type BuildRequestsResult = Pick<SubmitResult, "requests" | "waiting">;

async function rows<T extends Record<string, unknown>>(
  source: Queryable,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  return (await source.query(text, values)).rows as T[];
}

function supplierKey(supplierId: number | null): string {
  return supplierId === null ? "none" : String(supplierId);
}

async function allocatePoNumber(client: Queryable): Promise<string> {
  const row = (await rows<{ po_number: string }>(
    client,
    "SELECT $$PO-$$ || lpad(nextval($$staycrew.stocktake_po_number_seq$$)::text, 4, $$0$$) AS po_number",
  ))[0];
  return row.po_number;
}

async function insertLine(client: Queryable, requestId: number, line: NewLine): Promise<void> {
  await client.query(
    "INSERT INTO staycrew.stocktake_request_lines" +
      " (request_id, item_id, requested, name, count_unit, price, source_count_id," +
      " shelf, storage, incoming, par, high_to_pct, cover_pct, effective_par)" +
      " VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)",
    [
      requestId, line.item_id, line.requested, line.name, line.count_unit, line.price,
      line.source_count_id, line.shelf, line.storage, line.incoming, line.par,
      line.high_to_pct, line.cover_pct, line.effective_par,
    ],
  );
}

export async function buildRequestsForCount(
  client: PoolClient,
  countId: number,
): Promise<BuildRequestsResult> {
  const count = (await rows<CountRow>(
    client,
    "SELECT id, count_date::text AS count_date FROM staycrew.stocktake_counts WHERE id = $1",
    [countId],
  ))[0];
  if (!count) throw new StocktakeError("not_found");

  const countLines = await rows<CountLineRow>(
    client,
    `SELECT cl.item_id,
            i.name,
            i.count_unit,
            i.purchase_price AS price,
            i.follow_up_since::text AS follow_up_since,
            i.supplier_id AS item_supplier_id,
            supplier.name AS supplier_name,
            CASE WHEN supplier.id IS NOT NULL AND supplier.active
                 THEN supplier.order_days::int[] ELSE NULL END AS order_days,
            cl.shelf, cl.storage, cl.incoming, cl.par, cl.high_to_pct,
            cl.cover_pct, cl.effective_par, cl.shortage
     FROM staycrew.stocktake_count_lines cl
     JOIN staycrew.stocktake_items i ON i.id = cl.item_id
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = i.supplier_id
     WHERE cl.count_id = $1
     ORDER BY cl.item_id`,
    [countId],
  );

  const pendingRequests = await rows<PendingRequestRow>(
    client,
    `SELECT r.id, r.supplier_id, r.po_number, supplier.name AS supplier_name
     FROM staycrew.stocktake_requests r
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = r.supplier_id
     WHERE r.status = 'pending'
     ORDER BY r.id`,
  );
  const pendingLines = await rows<PendingLineRow>(
    client,
    `SELECT rl.request_id, rl.item_id, rl.requested, rl.name, rl.count_unit,
            rl.price, rl.source_count_id, rl.shelf, rl.storage, rl.incoming,
            rl.par, rl.high_to_pct, rl.cover_pct, rl.effective_par
     FROM staycrew.stocktake_request_lines rl
     JOIN staycrew.stocktake_requests r ON r.id = rl.request_id
     WHERE r.status = 'pending'
     ORDER BY rl.request_id, rl.item_id`,
  );

  const pendingBySupplier = new Map<string, PendingRequestRow>();
  for (const request of pendingRequests) {
    pendingBySupplier.set(supplierKey(request.supplier_id), request);
  }
  const linesByRequest = new Map<number, PendingLineRow[]>();
  for (const line of pendingLines) {
    const list = linesByRequest.get(line.request_id) ?? [];
    list.push(line);
    linesByRequest.set(line.request_id, list);
  }

  const orderedToday = new Set<number>();
  const newLinesBySupplier = new Map<string, NewLine[]>();
  const supplierNames = new Map<string, string | null>();
  const waiting: SubmitResult["waiting"] = [];

  for (const line of countLines) {
    const supplierId = line.order_days === null ? null : line.item_supplier_id;
    const supplierName = line.order_days === null ? null : line.supplier_name;
    const key = supplierKey(supplierId);
    supplierNames.set(key, supplierName);
    const laterFollowUp = line.follow_up_since !== null && line.follow_up_since > count.count_date;
    const ordered = isOrderDay(line.order_days, count.count_date) && !laterFollowUp;
    const shortage = line.shortage === null ? 0 : Number(line.shortage);

    if (ordered) {
      orderedToday.add(line.item_id);
      if (shortage > 0 && line.par !== null && line.effective_par !== null) {
        const list = newLinesBySupplier.get(key) ?? [];
        list.push({
          item_id: line.item_id,
          requested: shortage,
          name: line.name,
          count_unit: line.count_unit,
          price: line.price,
          source_count_id: countId,
          shelf: Number(line.shelf ?? 0),
          storage: Number(line.storage ?? 0),
          incoming: Number(line.incoming ?? 0),
          par: Number(line.par),
          high_to_pct: Number(line.high_to_pct ?? 0),
          cover_pct: Number(line.cover_pct ?? 0),
          effective_par: Number(line.effective_par),
        });
        newLinesBySupplier.set(key, list);
      }
    } else if (shortage > 0) {
      waiting.push({
        item_id: line.item_id,
        name: line.name,
        count_unit: line.count_unit,
        shortage,
        supplier_name: supplierName,
        next_order_day: nextOrderDay(line.order_days, count.count_date),
      });
    }
  }

  const keys = new Set<string>([...pendingBySupplier.keys(), ...newLinesBySupplier.keys()]);
  const orderedKeys = [...keys].sort((a, b) => {
    if (a === "none") return 1;
    if (b === "none") return -1;
    return Number(a) - Number(b);
  });

  const requests: SubmitResult["requests"] = [];

  for (const key of orderedKeys) {
    const pending = pendingBySupplier.get(key);
    const pendingLinesForRequest = pending ? linesByRequest.get(pending.id) ?? [] : [];
    const carried = pendingLinesForRequest.filter((line) => !orderedToday.has(line.item_id));
    const removed = pendingLinesForRequest.filter((line) => orderedToday.has(line.item_id));
    const newLines = newLinesBySupplier.get(key) ?? [];
    if (newLines.length === 0 && removed.length === 0) continue;

    const supplierId = pending ? pending.supplier_id : key === "none" ? null : Number(key);
    const supplierName = pending ? pending.supplier_name : supplierNames.get(key) ?? null;

    const allLines: NewLine[] = [
      ...newLines,
      ...carried.map((line) => ({
        item_id: line.item_id,
        requested: Number(line.requested),
        name: line.name,
        count_unit: line.count_unit,
        price: line.price,
        source_count_id: Number(line.source_count_id),
        shelf: Number(line.shelf),
        storage: Number(line.storage),
        incoming: Number(line.incoming),
        par: Number(line.par),
        high_to_pct: Number(line.high_to_pct),
        cover_pct: Number(line.cover_pct),
        effective_par: Number(line.effective_par),
      })),
    ];

    if (allLines.length === 0) {
      if (pending) {
        await client.query(
          "UPDATE staycrew.stocktake_requests SET status = 'replaced', replaced_by = NULL WHERE id = $1",
          [pending.id],
        );
      }
      continue;
    }

    if (pending) {
      await client.query(
        "UPDATE staycrew.stocktake_requests SET status = 'replaced' WHERE id = $1",
        [pending.id],
      );
    }

    const poNumber = supplierId === null ? null : await allocatePoNumber(client);
    const created = (await rows<{ id: number }>(
      client,
      `INSERT INTO staycrew.stocktake_requests (po_number, supplier_id, status, count_id)
       VALUES ($1, $2, 'pending', $3)
       RETURNING id`,
      [poNumber, supplierId, countId],
    ))[0];

    for (const line of allLines) await insertLine(client, created.id, line);

    if (pending) {
      await client.query(
        "UPDATE staycrew.stocktake_requests SET replaced_by = $2 WHERE id = $1",
        [pending.id, created.id],
      );
    }

    requests.push({
      request_id: created.id,
      po_number: poNumber,
      supplier_id: supplierId,
      supplier_name: supplierName,
      lines: allLines.map((line) => ({
        item_id: line.item_id,
        name: line.name,
        count_unit: line.count_unit,
        requested: line.requested,
      })),
    });
  }

  return { requests, waiting };
}

type DecisionRow = {
  id: number;
  status: RequestStatus;
  supplier_id: number | null;
  decided_by: number | null;
};

type DetailRow = {
  id: number;
  po_number: string | null;
  supplier_id: number | null;
  supplier_name: string | null;
  status: RequestStatus;
  count_id: number;
  count_date: string;
  created_at: string;
  decided_at: string | null;
  reject_reason: string | null;
  replaced_by: number | null;
  decided_by: number | null;
  decided_by_username: string | null;
};

type DetailLineRow = {
  id: number;
  item_id: number;
  name: string;
  count_unit: string;
  image_id: number | null;
  price: number | null;
  requested: number;
  confirmed: number | null;
  received: number | null;
  received_by: number | null;
  received_by_username: string | null;
  received_at: string | null;
  drop_reason: string | null;
  source_count_id: number;
  shelf: number;
  storage: number;
  incoming: number;
  par: number;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number;
};

type EventRow = {
  at: string;
  action: string;
  detail: Record<string, unknown>;
  actor_id: number | null;
  username: string | null;
};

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

async function latestPendingRequest(
  source: Queryable,
  supplierId: number | null,
  excludeId: number,
): Promise<number | null> {
  const row = (await rows<{ id: number }>(
    source,
    `SELECT id FROM staycrew.stocktake_requests
     WHERE status = 'pending'
       AND coalesce(supplier_id, 0) = coalesce($1, 0)
       AND id <> $2
     ORDER BY id
     LIMIT 1`,
    [supplierId, excludeId],
  ))[0];
  return row ? row.id : null;
}

function timelineText(action: string, detail: Record<string, unknown>): string {
  if (action === "approve-request") return "Approved";
  if (action === "reject-request") return `Rejected: ${String(detail.reason ?? "")}`;
  if (action === "drop-line") {
    return `Dropped ${String(detail.name ?? "line")}: ${String(detail.reason ?? "")}`;
  }
  if (action === "adjust-line") {
    return `Reduced ${String(detail.name ?? "line")} to ${String(detail.new ?? "")}: ${String(detail.reason ?? "")}`;
  }
  if (action === "receive-line") {
    return `Received ${String(detail.new ?? "")} of ${String(detail.name ?? "line")}`;
  }
  if (action === "close-request") return "Closed";
  return action;
}

export async function readRequestDetail(
  source: Queryable,
  requestId: number,
): Promise<RequestDetail> {
  const request = (await rows<DetailRow>(
    source,
    `SELECT r.id, r.po_number, r.supplier_id, supplier.name AS supplier_name,
            r.status, r.count_id, c.count_date::text AS count_date,
            r.created_at, r.decided_at, r.reject_reason, r.replaced_by,
            r.decided_by, decider.username AS decided_by_username
     FROM staycrew.stocktake_requests r
     JOIN staycrew.stocktake_counts c ON c.id = r.count_id
     LEFT JOIN staycrew.stocktake_suppliers supplier ON supplier.id = r.supplier_id
     LEFT JOIN staycrew.users decider ON decider.id = r.decided_by
     WHERE r.id = $1`,
    [requestId],
  ))[0];
  if (!request) throw new StocktakeError("not_found");

  const lineRows = await rows<DetailLineRow>(
    source,
    `SELECT rl.id, rl.item_id, rl.name, rl.count_unit, i.image_id, rl.price,
            rl.requested, rl.confirmed, rl.received, rl.received_by,
            receiver.username AS received_by_username, rl.received_at,
            rl.drop_reason, rl.source_count_id, rl.shelf, rl.storage, rl.incoming,
            rl.par, rl.high_to_pct, rl.cover_pct, rl.effective_par
     FROM staycrew.stocktake_request_lines rl
     JOIN staycrew.stocktake_items i ON i.id = rl.item_id
     LEFT JOIN staycrew.users receiver ON receiver.id = rl.received_by
     WHERE rl.request_id = $1
     ORDER BY rl.id`,
    [requestId],
  );

  const adjustmentRows = await rows<EventRow>(
    source,
    `SELECT e.at, e.action, e.detail, e.actor_id, u.username
     FROM staycrew.stocktake_events e
     LEFT JOIN staycrew.users u ON u.id = e.actor_id
     WHERE e.entity_type = 'request' AND e.entity_id = $1 AND e.action = 'adjust-line'
     ORDER BY e.at, e.id`,
    [requestId],
  );
  const adjustmentsByLine = new Map<number, RequestLine["adjustments"]>();
  for (const event of adjustmentRows) {
    if (event.actor_id === null) continue;
    const lineId = Number(event.detail.line_id);
    const list = adjustmentsByLine.get(lineId) ?? [];
    list.push({
      at: event.at,
      by: person(event.actor_id, event.username),
      from: Number(event.detail.old),
      to: Number(event.detail.new),
      reason: String(event.detail.reason ?? ""),
      image_id: event.detail.image_id === null || event.detail.image_id === undefined
        ? null
        : Number(event.detail.image_id),
    });
    adjustmentsByLine.set(lineId, list);
  }

  const lines: RequestLine[] = lineRows.map((line) => {
    const expected = line.confirmed ?? line.requested;
    const received = line.received === null ? null : Number(line.received);
    return {
      id: line.id,
      item_id: line.item_id,
      name: line.name,
      count_unit: line.count_unit,
      image_id: line.image_id,
      price: line.price,
      requested: Number(line.requested),
      confirmed: line.confirmed === null ? null : Number(line.confirmed),
      received,
      received_by: line.received_by === null ? null : person(line.received_by, line.received_by_username),
      received_at: line.received_at,
      expected,
      short: received === null ? 0 : Math.max(0, expected - received),
      finished: line.drop_reason !== null || received !== null || line.confirmed === 0,
      drop_reason: line.drop_reason,
      source_count_id: line.source_count_id,
      shelf: Number(line.shelf),
      storage: Number(line.storage),
      incoming: Number(line.incoming),
      par: Number(line.par),
      high_to_pct: Number(line.high_to_pct),
      cover_pct: Number(line.cover_pct),
      effective_par: Number(line.effective_par),
      adjustments: adjustmentsByLine.get(line.id) ?? [],
    };
  });

  const events = await rows<EventRow>(
    source,
    `SELECT e.at, e.action, e.detail, e.actor_id, u.username
     FROM staycrew.stocktake_events e
     LEFT JOIN staycrew.users u ON u.id = e.actor_id
     WHERE e.entity_type = 'request' AND e.entity_id = $1
     ORDER BY e.at, e.id`,
    [requestId],
  );

  const receivedCount = lines.filter((line) => line.received !== null).length;
  return {
    id: request.id,
    po_number: request.po_number,
    supplier_id: request.supplier_id,
    supplier_name: request.supplier_name,
    status: request.status,
    partly_received: receivedCount > 0 && receivedCount < lines.length,
    line_count: lines.length,
    created_at: request.created_at,
    decided_at: request.decided_at,
    reject_reason: request.reject_reason,
    count_id: request.count_id,
    count_date: request.count_date,
    decided_by: request.decided_by === null ? null : person(request.decided_by, request.decided_by_username),
    replaced_by: request.replaced_by,
    latest_request_id: await latestPendingRequest(source, request.supplier_id, request.id),
    read_only: request.supplier_id === null,
    lines,
    timeline: events.map((event) => ({
      at: event.at,
      action: event.action,
      by: event.actor_id === null ? null : person(event.actor_id, event.username),
      text: timelineText(event.action, event.detail),
    })),
  };
}

async function lockRequest(client: PoolClient, requestId: number): Promise<DecisionRow> {
  const row = (await rows<DecisionRow>(
    client,
    "SELECT id, status, supplier_id, decided_by FROM staycrew.stocktake_requests WHERE id = $1 FOR UPDATE",
    [requestId],
  ))[0];
  if (!row) throw new StocktakeError("not_found");
  return row;
}

async function requirePending(client: PoolClient, request: DecisionRow): Promise<void> {
  if (request.status === "replaced") {
    throw new StocktakeError("request_replaced", {
      latest_request_id: await latestPendingRequest(client, request.supplier_id, request.id),
    });
  }
  if (request.status !== "pending") {
    const username = request.decided_by === null
      ? null
      : (await rows<{ username: string }>(
          client,
          "SELECT username FROM staycrew.users WHERE id = $1",
          [request.decided_by],
        ))[0]?.username ?? null;
    throw new StocktakeError("already_decided", {
      status: request.status,
      decided_by: request.decided_by === null ? null : person(request.decided_by, username),
    });
  }
  if (request.supplier_id === null) throw new StocktakeError("supplier_required");
}

async function setFollowUp(client: PoolClient, itemIds: number[]): Promise<void> {
  if (itemIds.length === 0) return;
  await client.query(
    `UPDATE staycrew.stocktake_items
     SET follow_up_since = CASE
       WHEN follow_up_since IS NULL OR follow_up_since < $2::date THEN $2::date
       ELSE follow_up_since END
     WHERE id = ANY($1::bigint[])`,
    [itemIds, stocktakeDate()],
  );
}

export async function approveRequest(
  db: PostgresDatabase,
  requestId: number,
  input: { drops?: ApproveInput["drops"] },
  actor: StocktakeActor,
): Promise<RequestDetail> {
  authorizeActor(actor, ["purchasing"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const drops = input.drops ?? [];
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const request = await lockRequest(client, requestId);
    await requirePending(client, request);

    const lineRows = await rows<{ id: number; item_id: number; name: string }>(
      client,
      "SELECT id, item_id, name FROM staycrew.stocktake_request_lines WHERE request_id = $1 ORDER BY id",
      [requestId],
    );
    const byId = new Map(lineRows.map((line) => [line.id, line]));
    const droppedIds = new Set<number>();
    for (const drop of drops) {
      if (drop.reason.trim() === "") {
        throw invalidInputError([{ path: ["drops"], message: "A reason is required to drop a line." }]);
      }
      if (!byId.has(drop.line_id)) {
        throw invalidInputError([{ path: ["drops"], message: "That line is not on this request." }]);
      }
      droppedIds.add(drop.line_id);
    }
    if (lineRows.length - droppedIds.size < 1) throw new StocktakeError("no_lines_left");

    for (const drop of drops) {
      const line = byId.get(drop.line_id)!;
      await client.query(
        "UPDATE staycrew.stocktake_request_lines SET drop_reason = $2 WHERE id = $1 AND request_id = $3",
        [drop.line_id, drop.reason, requestId],
      );
      await recordEvent(client, actor, {
        action: "drop-line",
        entityType: "request",
        entityId: requestId,
        detail: changeDetail({ drop_reason: null }, { drop_reason: drop.reason }, drop.reason, {
          line_id: drop.line_id,
          name: line.name,
        }),
      });
    }
    await setFollowUp(client, [...new Set(drops.map((drop) => byId.get(drop.line_id)!.item_id))]);

    await client.query(
      `UPDATE staycrew.stocktake_requests
       SET status = 'incoming', decided_by = $2, decided_at = clock_timestamp()
       WHERE id = $1`,
      [requestId, actor.userId],
    );
    await recordEvent(client, actor, {
      action: "approve-request",
      entityType: "request",
      entityId: requestId,
      detail: changeDetail({ status: "pending" }, { status: "incoming" }),
    });
    return readRequestDetail(client, requestId);
  });
  await writeAudit(db, actor, "approve-request", `request #${requestId}`);
  return outcome;
}

export async function rejectRequest(
  db: PostgresDatabase,
  requestId: number,
  input: { reason: string },
  actor: StocktakeActor,
): Promise<RequestDetail> {
  authorizeActor(actor, ["purchasing"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const reason = input.reason;
  if (reason.trim() === "") {
    throw invalidInputError([{ path: ["reason"], message: "A reason is required." }]);
  }
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const request = await lockRequest(client, requestId);
    await requirePending(client, request);
    const itemIds = (await rows<{ item_id: number }>(
      client,
      "SELECT item_id FROM staycrew.stocktake_request_lines WHERE request_id = $1",
      [requestId],
    )).map((line) => line.item_id);
    await setFollowUp(client, itemIds);
    await client.query(
      `UPDATE staycrew.stocktake_requests
       SET status = 'rejected', decided_by = $2, decided_at = clock_timestamp(), reject_reason = $3
       WHERE id = $1`,
      [requestId, actor.userId, reason],
    );
    await recordEvent(client, actor, {
      action: "reject-request",
      entityType: "request",
      entityId: requestId,
      detail: changeDetail({ status: "pending" }, { status: "rejected" }, reason),
    });
    return readRequestDetail(client, requestId);
  });
  await writeAudit(db, actor, "reject-request", `request #${requestId}`);
  return outcome;
}

type LineStateRow = {
  id: number;
  item_id: number;
  name: string;
  requested: number;
  confirmed: number | null;
  received: number | null;
  drop_reason: string | null;
};

type EvidenceRow = {
  id: number;
  kind: string;
  request_line_id: number | null;
  created_by: number;
  stored_at: string | null;
  attached_at: string | null;
  deleted_at: string | null;
  purged_at: string | null;
  created_at: string;
};

const EVIDENCE_LIFETIME_MS = 24 * 60 * 60 * 1000;

async function lockLine(client: PoolClient, requestId: number, lineId: number): Promise<LineStateRow> {
  const row = (await rows<LineStateRow>(
    client,
    `SELECT id, item_id, name, requested, confirmed, received, drop_reason
     FROM staycrew.stocktake_request_lines
     WHERE id = $1 AND request_id = $2
     FOR UPDATE`,
    [lineId, requestId],
  ))[0];
  if (!row) throw new StocktakeError("not_found");
  return row;
}

function lineFinished(line: LineStateRow): boolean {
  return line.drop_reason !== null || line.received !== null || line.confirmed === 0;
}

async function requireIncoming(client: PoolClient, request: DecisionRow): Promise<void> {
  if (request.status !== "incoming") {
    throw new StocktakeError("not_incoming", { status: request.status });
  }
}

/** All lines finished means Received when something arrived and Closed when
 * nothing did (design §6). T19 reuses this after a receipt. */
async function settleRequestStatus(
  client: PoolClient,
  requestId: number,
  actor: StocktakeActor,
): Promise<void> {
  const lines = await rows<{ drop_reason: string | null; received: number | null; confirmed: number | null }>(
    client,
    "SELECT drop_reason, received, confirmed FROM staycrew.stocktake_request_lines WHERE request_id = $1",
    [requestId],
  );
  const finished = lines.every((line) => line.drop_reason !== null || line.received !== null || line.confirmed === 0);
  if (!finished) return;
  const status = lines.some((line) => (line.received ?? 0) > 0) ? "received" : "closed";
  const changed = await client.query(
    "UPDATE staycrew.stocktake_requests SET status = $2 WHERE id = $1 AND status = 'incoming'",
    [requestId, status],
  );
  if (changed.rowCount === 0) return;
  await recordEvent(client, actor, {
    action: "close-request",
    entityType: "request",
    entityId: requestId,
    detail: changeDetail({ status: "incoming" }, { status }),
  });
}

export async function adjustLine(
  db: PostgresDatabase,
  requestId: number,
  lineId: number,
  input: AdjustInput,
  actor: StocktakeActor,
): Promise<RequestDetail> {
  authorizeActor(actor, ["purchasing"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const reason = input.reason;
  if (reason.trim() === "") {
    throw invalidInputError([{ path: ["reason"], message: "A reason is required." }]);
  }
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const request = await lockRequest(client, requestId);
    await requireIncoming(client, request);
    const line = await lockLine(client, requestId, lineId);
    if (lineFinished(line)) throw new StocktakeError("line_finished", { line_ids: [lineId] });
    const expected = line.confirmed ?? Number(line.requested);
    if (input.quantity > expected) {
      throw invalidInputError([{
        path: ["quantity"],
        message: "The confirmed quantity must be lower than the expected quantity.",
      }]);
    }
    if (input.quantity === expected) {
      return { detail: await readRequestDetail(client, requestId), changed: false };
    }

    let imageId: number | null = null;
    if (input.evidence_image_id !== undefined && input.evidence_image_id !== null) {
      imageId = input.evidence_image_id;
      const image = (await rows<EvidenceRow>(
        client,
        `SELECT id, kind, request_line_id, created_by, stored_at, attached_at, deleted_at, purged_at, created_at
         FROM staycrew.stocktake_images
         WHERE id = $1`,
        [imageId],
      ))[0];
      const usable = image !== undefined &&
        image.kind === "order_evidence" &&
        image.request_line_id === lineId &&
        image.created_by === actor.userId &&
        image.stored_at !== null &&
        image.attached_at === null &&
        image.deleted_at === null &&
        image.purged_at === null &&
        Date.parse(image.created_at) > Date.now() - EVIDENCE_LIFETIME_MS;
      if (!usable) throw new StocktakeError("image_unavailable");
    }

    const eventId = await recordEvent(client, actor, {
      action: "adjust-line",
      entityType: "request",
      entityId: requestId,
      detail: changeDetail(expected, input.quantity, reason, {
        line_id: lineId,
        name: line.name,
        image_id: imageId,
      }),
    });
    await client.query(
      "UPDATE staycrew.stocktake_request_lines SET confirmed = $2 WHERE id = $1",
      [lineId, input.quantity],
    );
    if (imageId !== null) {
      await client.query(
        `UPDATE staycrew.stocktake_images
         SET attached_at = clock_timestamp(), event_id = $2
         WHERE id = $1 AND attached_at IS NULL`,
        [imageId, eventId],
      );
    }
    await setFollowUp(client, [line.item_id]);
    await settleRequestStatus(client, requestId, actor);
    return { detail: await readRequestDetail(client, requestId), changed: true };
  });
  if (outcome.changed) {
    await writeAudit(db, actor, "adjust-line", `request #${requestId} line #${lineId} to ${input.quantity}`);
  }
  return outcome.detail;
}

/** A delivery is added to the open count storage so the goods are not
 * ordered twice; the line must be checked again (design section 6). */
async function addReceiptToOpenCount(client: PoolClient, itemId: number, quantity: number): Promise<void> {
  await client.query(
    `UPDATE staycrew.stocktake_count_lines line
     SET storage = CASE WHEN line.storage IS NULL THEN NULL ELSE line.storage + $2 END,
         confirmed = false,
         revision = nextval('staycrew.stocktake_count_line_revision_seq')
     FROM staycrew.stocktake_counts count
     WHERE count.id = line.count_id
       AND count.status = 'open'
       AND line.item_id = $1`,
    [itemId, quantity],
  );
}

export async function receiveRequest(
  db: PostgresDatabase,
  requestId: number,
  input: ReceiveInput,
  actor: StocktakeActor,
): Promise<RequestDetail> {
  authorizeActor(actor, ["storekeeper"]);
  if (actor.userId === null) throw new StocktakeError("stocktake_unavailable");
  const lineIds = input.lines.map((line) => line.line_id);
  if (new Set(lineIds).size !== lineIds.length) {
    throw invalidInputError([{ path: ["lines"], message: "Each line can be received once." }]);
  }
  const outcome = await withStocktakeTransaction(db, async (client) => {
    const request = await lockRequest(client, requestId);
    const entries: { line: LineStateRow; received: number }[] = [];
    const finished: number[] = [];
    for (const entry of input.lines) {
      const line = await lockLine(client, requestId, entry.line_id);
      if (lineFinished(line)) finished.push(line.id);
      entries.push({ line, received: entry.received });
    }
    if (finished.length > 0) throw new StocktakeError("line_finished", { line_ids: finished });
    await requireIncoming(client, request);

    const shortItems: number[] = [];
    for (const { line, received } of entries) {
      const expected = line.confirmed ?? Number(line.requested);
      await client.query(
        `UPDATE staycrew.stocktake_request_lines
         SET received = $2, received_by = $3, received_at = clock_timestamp()
         WHERE id = $1`,
        [line.id, received, actor.userId],
      );
      await recordEvent(client, actor, {
        action: "receive-line",
        entityType: "request",
        entityId: requestId,
        detail: changeDetail(null, received, undefined, {
          line_id: line.id,
          name: line.name,
          short: Math.max(0, expected - received),
        }),
      });
      if (received > 0) await addReceiptToOpenCount(client, line.item_id, received);
      if (received < expected) shortItems.push(line.item_id);
    }
    await setFollowUp(client, shortItems);
    await settleRequestStatus(client, requestId, actor);
    return readRequestDetail(client, requestId);
  });
  await writeAudit(db, actor, "receive-lines", `request #${requestId} lines ${lineIds.join(", ")}`);
  return outcome;
}
