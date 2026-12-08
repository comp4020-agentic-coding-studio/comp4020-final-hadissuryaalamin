import type { ApplicationDatabase } from "../db/postgres.ts";
import type { StockItem } from "./catalogue.ts";

export interface Shortfall {
  item: StockItem;
  counted: number;
  short: number;
}

export const SHORTFALL_SQL = `SELECT i.id, i.name, i.category, i.unit, i.par, i.par_unit, i.supplier, i.stocktake_type, i.active,
  COALESCE(c.quantity, 0) AS counted, i.par - COALESCE(c.quantity, 0) AS short
  FROM stocktake_sessions s JOIN stock_items i ON i.stocktake_type = s.type
  LEFT JOIN stock_counts c ON c.session_id = s.id AND c.item_id = i.id
  WHERE s.id = ? AND i.active = true AND i.par > COALESCE(c.quantity, 0)
  ORDER BY lower(i.category), lower(i.name), i.id`;

type ShortfallRow = Omit<StockItem, "active"> & { active: boolean | number; counted: number; short: number };

export function toShortfall(rows: unknown[]): Shortfall[] {
  return (rows as ShortfallRow[]).map(({ counted, short, active, ...item }) => ({ item: { ...item, active: Boolean(active) }, counted, short }));
}

export async function shortfallFor(db: ApplicationDatabase, sessionId: number): Promise<Shortfall[]> {
  return toShortfall(await db.prepare(SHORTFALL_SQL).all(sessionId));
}
