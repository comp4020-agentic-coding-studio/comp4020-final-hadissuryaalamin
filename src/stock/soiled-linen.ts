import type { ApplicationDatabase } from "../db/postgres.ts";
import { isOrderLineQuantity } from "./orders.ts";

const SHEET_TYPES = ["plain", "top", "single-fitted", "single-top"] as const;
type SheetType = typeof SHEET_TYPES[number];
const REPORT_FIELDS = "id, reported_by, CAST(arrival_date AS TEXT) AS arrival_date, sheet_type, pieces, delivery_reference, notes, created_at";

interface ReportInput {
  reportedBy: number;
  arrivalDate: unknown;
  sheetType: unknown;
  pieces: unknown;
  deliveryReference?: unknown;
  notes?: unknown;
}

interface SoiledLinenReport {
  id: number;
  reported_by: number | null;
  arrival_date: string;
  sheet_type: SheetType;
  pieces: number;
  delivery_reference: string | null;
  notes: string | null;
  created_at: string;
}

export class LinenReportError extends Error {}

function optionalText(value: unknown, label: string): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new LinenReportError(`${label} must be text.`);
  return value.trim() || null;
}

export async function fileReport(db: ApplicationDatabase, input: ReportInput): Promise<SoiledLinenReport> {
  const { arrivalDate, pieces } = input;
  const parsed = typeof arrivalDate === "string" && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(arrivalDate) ? new Date(`${arrivalDate}T00:00:00Z`) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== arrivalDate) {
    throw new LinenReportError("Enter a valid arrival date in YYYY-MM-DD format.");
  }
  const sheetType = SHEET_TYPES.find((type) => type === input.sheetType);
  if (!sheetType) throw new LinenReportError("Choose a valid sheet type.");
  if (!isOrderLineQuantity(pieces, 1)) throw new LinenReportError("Pieces must be a positive whole number up to 2,147,483,647.");
  return await db.prepare(`INSERT INTO soiled_linen_reports (reported_by, arrival_date, sheet_type, pieces, delivery_reference, notes)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING ${REPORT_FIELDS}`).get(input.reportedBy, arrivalDate, sheetType, pieces,
    optionalText(input.deliveryReference, "Delivery reference"), optionalText(input.notes, "Notes")) as SoiledLinenReport;
}

export async function listReports(db: ApplicationDatabase): Promise<SoiledLinenReport[]> {
  return await db.prepare(`SELECT ${REPORT_FIELDS} FROM soiled_linen_reports ORDER BY arrival_date DESC, id DESC`).all() as SoiledLinenReport[];
}
