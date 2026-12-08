import type Database from "better-sqlite3";

// Single idempotent migration script, run at startup (and by every test that
// opens a connection). No migration framework — the data model is small and
// fixed per epic.md; this is the whole history.
//
// Table shapes come from epic.md's "Data model" section:
// - users: id, username (unique), password_hash, role (admin|cleaner)
// - cleaners: user_id (FK -> users.id), rank (legend|awesome|normal, default normal),
//   slack_user_id (nullable, unique when set; added by the column check in migrate())
// - reviews: id, cleaner_id (FK), stars (1-5), period (YYYY-MM), created_at
// - properties: id, name, address
// - picks: id, cleaner_id (FK), property_id (FK, unique), slot (1-5, unique per cleaner_id)
// - assistant_usage: id, user_id (FK -> users.id), input_tokens, output_tokens, created_at
// - tool_access: per-user grant to one hub tool (src/tools/); separate from users.role on purpose
// - stock_items: the stocktake catalogue (src/stock/); par is the target quantity, null when none is set
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'cleaner'))
  )`,
  `CREATE TABLE IF NOT EXISTS cleaners (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    rank TEXT NOT NULL DEFAULT 'normal' CHECK (rank IN ('legend', 'awesome', 'normal'))
  )`,
  `CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cleaner_id INTEGER NOT NULL REFERENCES cleaners(user_id),
    stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    period TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_cleaner_period ON reviews(cleaner_id, period)`,
  `CREATE TABLE IF NOT EXISTS properties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    address TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS picks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cleaner_id INTEGER NOT NULL REFERENCES cleaners(user_id),
    property_id INTEGER NOT NULL UNIQUE REFERENCES properties(id),
    slot INTEGER NOT NULL CHECK (slot BETWEEN 1 AND 5),
    UNIQUE (cleaner_id, slot)
  )`,
  `CREATE TABLE IF NOT EXISTS assistant_usage (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE TABLE IF NOT EXISTS pending_proposals (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, payload TEXT NOT NULL,
    description TEXT NOT NULL, expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS pending_proposals_expiry_idx ON pending_proposals(expires_at)`,
  `CREATE TABLE IF NOT EXISTS slack_jobs (
    event_id TEXT PRIMARY KEY, actor_key TEXT NOT NULL, created_at INTEGER NOT NULL, payload TEXT, response TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','dead')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5), lease_token TEXT,
    available_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS slack_jobs_ready_idx ON slack_jobs(available_at) WHERE status IN ('pending','processing')`,
  `CREATE INDEX IF NOT EXISTS slack_jobs_expiry_idx ON slack_jobs(expires_at)`,
  `CREATE INDEX IF NOT EXISTS slack_jobs_actor_idx ON slack_jobs(actor_key,created_at,event_id) WHERE status IN ('pending','processing')`,
  `CREATE TABLE IF NOT EXISTS tool_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool_slug TEXT NOT NULL,
    tool_role TEXT NOT NULL,
    granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (user_id, tool_slug)
  )`,
  `CREATE TABLE IF NOT EXISTS stock_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    category TEXT NOT NULL CHECK (length(trim(category)) > 0),
    unit TEXT,
    par INTEGER CHECK (par IS NULL OR (par >= 0 AND par <= 1000000)),
    par_unit TEXT,
    supplier TEXT,
    stocktake_type TEXT NOT NULL CHECK (stocktake_type IN ('stock', 'capital_linen')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
  )`,
  `CREATE INDEX IF NOT EXISTS stock_items_type_category_idx ON stock_items(stocktake_type, category)`,
  // SQLite's INTEGER affinity accepts fractions, and an existing catalogue can still have REAL affinity.
  `CREATE TRIGGER IF NOT EXISTS stock_items_par_insert BEFORE INSERT ON stock_items
    WHEN NEW.par NOT BETWEEN 0 AND 1000000 OR NEW.par != CAST(NEW.par AS INTEGER)
    BEGIN SELECT RAISE(ABORT, 'Par must be a whole number from 0 to 1000000.'); END`,
  `CREATE TRIGGER IF NOT EXISTS stock_items_par_update BEFORE UPDATE OF par ON stock_items
    WHEN NEW.par NOT BETWEEN 0 AND 1000000 OR NEW.par != CAST(NEW.par AS INTEGER)
    BEGIN SELECT RAISE(ABORT, 'Par must be a whole number from 0 to 1000000.'); END`,
  `CREATE TABLE IF NOT EXISTS stocktake_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK (type IN ('stock', 'capital_linen')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'finished')),
    counted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at TEXT,
    CHECK ((status = 'open') = (finished_at IS NULL))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS stocktake_sessions_open_type_idx ON stocktake_sessions(type) WHERE status = 'open'`,
  `CREATE INDEX IF NOT EXISTS stocktake_sessions_counter_idx ON stocktake_sessions(counted_by)`,
  `CREATE TABLE IF NOT EXISTS stock_counts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES stocktake_sessions(id),
    item_id INTEGER NOT NULL REFERENCES stock_items(id),
    quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 0 AND 2147483647),
    counted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (session_id, item_id)
  )`,
  `CREATE INDEX IF NOT EXISTS stock_counts_item_idx ON stock_counts(item_id)`,
  `CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reference TEXT NOT NULL UNIQUE,
    supplier TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'requested', 'placed', 'received', 'cancelled')),
    created_from_session_id INTEGER REFERENCES stocktake_sessions(id),
    requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    requested_at TEXT,
    slack_channel TEXT,
    slack_message_ts TEXT,
    placed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    placed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (created_from_session_id, supplier)
  )`,
  `CREATE TABLE IF NOT EXISTS purchase_order_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
    item_id INTEGER NOT NULL REFERENCES stock_items(id),
    item_name TEXT NOT NULL,
    counted INTEGER NOT NULL CHECK (typeof(counted) = 'integer' AND counted >= 0),
    requested INTEGER NOT NULL CHECK (typeof(requested) = 'integer' AND requested > 0),
    ordered INTEGER NOT NULL DEFAULT 0 CHECK (typeof(ordered) = 'integer' AND ordered BETWEEN 0 AND 2147483647),
    UNIQUE (order_id, item_id)
  )`,
  `CREATE INDEX IF NOT EXISTS purchase_order_lines_item_idx ON purchase_order_lines(item_id)`,
  `CREATE TABLE IF NOT EXISTS deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES purchase_orders(id),
    received_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS deliveries_order_idx ON deliveries(order_id)`,
  `CREATE INDEX IF NOT EXISTS deliveries_receiver_idx ON deliveries(received_by)`,
  `CREATE TABLE IF NOT EXISTS delivery_lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    delivery_id INTEGER NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
    order_line_id INTEGER NOT NULL REFERENCES purchase_order_lines(id),
    quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 2147483647),
    UNIQUE (delivery_id, order_line_id)
  )`,
  `CREATE INDEX IF NOT EXISTS delivery_lines_order_line_idx ON delivery_lines(order_line_id)`,
  `CREATE TABLE IF NOT EXISTS soiled_linen_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    arrival_date TEXT NOT NULL CHECK (length(arrival_date) = 10 AND date(arrival_date, '+0 days') IS arrival_date),
    sheet_type TEXT NOT NULL CHECK (sheet_type IN ('plain', 'top', 'single-fitted', 'single-top')),
    pieces INTEGER NOT NULL CHECK (typeof(pieces) = 'integer' AND pieces BETWEEN 1 AND 2147483647),
    delivery_reference TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  )`,
  `CREATE INDEX IF NOT EXISTS soiled_linen_reports_reporter_idx ON soiled_linen_reports(reported_by)`,
];

/** Runs every CREATE TABLE/INDEX statement. Safe to call repeatedly. */
export function migrate(db: Database.Database): void {
  const run = db.transaction(() => {
    for (const statement of MIGRATIONS) {
      db.exec(statement);
    }
    // SQLite has no ADD COLUMN IF NOT EXISTS, so check the table first. The
    // column is added here (not in CREATE TABLE) so old databases gain it too.
    const columns = db.prepare("PRAGMA table_info(cleaners)").all() as { name: string }[];
    if (!columns.some((c) => c.name === "slack_user_id")) {
      db.exec("ALTER TABLE cleaners ADD COLUMN slack_user_id TEXT");
    }
    const itemColumns = db.prepare("PRAGMA table_info(stock_items)").all() as { name: string }[];
    if (!itemColumns.some((column) => column.name === "import_key")) {
      db.exec("ALTER TABLE stock_items ADD COLUMN import_key TEXT");
    }
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS stock_items_import_key_idx ON stock_items(import_key)");
    const orderColumns = db.prepare("PRAGMA table_info(purchase_orders)").all() as { name: string }[];
    if (!orderColumns.some((column) => column.name === "slack_attempt_id")) {
      db.exec("ALTER TABLE purchase_orders ADD COLUMN slack_attempt_id TEXT");
      db.exec("ALTER TABLE purchase_orders ADD COLUMN slack_attempt_at TEXT");
    }
    // ALTER TABLE cannot add a UNIQUE column, so enforce it with an index.
    // NULLs are distinct in SQLite, so any number of unmapped cleaners is fine.
    db.exec(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_cleaners_slack_user_id ON cleaners(slack_user_id)",
    );
    // Property names are unique ignoring case and surrounding spaces. A database
    // that already holds duplicates can't take the index, so it boots without it
    // until they're removed; the app-level check in api/admin.ts still applies.
    const duplicateNames = db
      .prepare("SELECT 1 FROM properties GROUP BY lower(trim(name)) HAVING COUNT(*) > 1 LIMIT 1")
      .get();
    if (duplicateNames) {
      console.warn("properties: duplicate names present, unique-name index not created");
    } else {
      db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_properties_name ON properties(lower(trim(name)))",
      );
    }
  });
  run();
}
