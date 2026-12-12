import type Database from "better-sqlite3";
import { PreferredPropertyPostgres } from "../postgres.ts";
import { PostgresDatabase, type ApplicationDatabase } from "../../../db/postgres.ts";
import type { PropertyRow } from "../../../db/types.ts";

export function propertyLabel(db: Database.Database, propertyId: number): string;
export function propertyLabel(db: PostgresDatabase, propertyId: number): Promise<string>;
export function propertyLabel(db: ApplicationDatabase, propertyId: number): string | Promise<string>;
export function propertyLabel(db: ApplicationDatabase, propertyId: number): string | Promise<string> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).propertyLabel(propertyId);
  const row = db.prepare("SELECT name FROM properties WHERE id = ?").get(propertyId) as { name: string } | undefined;
  return row ? `property ${propertyId} "${row.name}"` : `property ${propertyId}`;
}

/** Body of `GET /api/properties`: every property with its current claimant, if any. */
type Properties = Awaited<ReturnType<PreferredPropertyPostgres["getProperties"]>>;
export function getPropertiesList(db: Database.Database): Properties;
export function getPropertiesList(db: PostgresDatabase): Promise<Properties>;
export function getPropertiesList(db: ApplicationDatabase): Properties | Promise<Properties>;
export function getPropertiesList(db: ApplicationDatabase): Properties | Promise<Properties> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).getProperties();
  const rows = db
    .prepare(
      `SELECT p.id, p.name, p.address, u.username AS owner_username
       FROM properties p
       LEFT JOIN picks pk ON pk.property_id = p.id
       LEFT JOIN users u ON u.id = pk.cleaner_id
       ORDER BY p.id`,
    )
    .all() as { id: number; name: string; address: string; owner_username: string | null }[];

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    address: r.address,
    owner: r.owner_username ?? null,
  }));
}

/** True if another property already has this name, ignoring case and surrounding spaces. */
export function propertyNameTaken(db: Database.Database, name: string, excludeId?: number): boolean;
export function propertyNameTaken(db: PostgresDatabase, name: string, excludeId?: number): Promise<boolean>;
export function propertyNameTaken(db: ApplicationDatabase, name: string, excludeId?: number): boolean | Promise<boolean>;
export function propertyNameTaken(db: ApplicationDatabase, name: string, excludeId?: number): boolean | Promise<boolean> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).propertyNameTaken(name, excludeId);
  return (
    db
      .prepare("SELECT 1 FROM properties WHERE lower(trim(name)) = lower(trim(?)) AND id != ?")
      .get(name, excludeId ?? -1) !== undefined
  );
}

/** Inserts a property row and returns it — the body of `POST /api/properties`,
 * extracted so the assistant's `propose_create_properties_from_file` /
 * `execute_pending_action` path (task 004) can call it directly. */
export function createProperty(db: Database.Database, name: string, address: string): PropertyRow;
export function createProperty(db: PostgresDatabase, name: string, address: string): Promise<PropertyRow>;
export function createProperty(db: ApplicationDatabase, name: string, address: string): PropertyRow | Promise<PropertyRow>;
export function createProperty(db: ApplicationDatabase, name: string, address: string): PropertyRow | Promise<PropertyRow> {
  if (db instanceof PostgresDatabase) return new PreferredPropertyPostgres(db).createProperty(name, address);
  const result = db.prepare("INSERT INTO properties (name, address) VALUES (?, ?)").run(name, address);
  return db.prepare("SELECT * FROM properties WHERE id = ?").get(result.lastInsertRowid) as PropertyRow;
}
