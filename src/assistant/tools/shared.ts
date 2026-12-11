import type { ApplicationDatabase } from "../../db/postgres.ts";
import { propertyNameTaken } from "../../features/preferred-property/properties/index.ts";

/** Joins up to `cap` names, appending a "+N more" suffix past that. */
export function formatNameList(names: string[], cap = 10): string {
  if (names.length <= cap) return names.join(", ");
  return `${names.slice(0, cap).join(", ")}, +${names.length - cap} more`;
}

export const NO_FILE_MESSAGE = "No file was attached. Attach a CSV and try again.";

/** Splits rows into ones that can be created and names that already exist (in the DB or earlier in `rows`). */
export async function splitNewProperties(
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
