import type { Role } from "../db/types.ts";

export interface Tool {
  slug: string;
  name: string;
  description: string;
  status: "live" | "in-testing";
  /** Key into the ICONS map in public/shell.js. */
  icon: string;
  /** Roles that see the tool without needing a grant. */
  roles: readonly Role[];
  entry: string;
}

export const TOOLS: readonly Tool[] = [
  {
    slug: "cleaner-performance",
    name: "Cleaner performance",
    description: "Dashboard, cleaners, properties, reviews and the assistant.",
    status: "live",
    icon: "chart",
    roles: ["admin", "cleaner"],
    entry: "/home.html",
  },
  {
    slug: "stocktake-delivery",
    name: "Stocktake and delivery",
    description: "Count stock and plan deliveries across properties.",
    status: "in-testing",
    icon: "building",
    // Cleaners are deliberately absent: they reach this tool only by grant.
    roles: ["admin"],
    entry: "/stock.html",
  },
];

/** Tools a signed-in user can open: those open to their role, plus any granted by slug. */
export function toolsFor(role: Role, grants: readonly string[]): Tool[] {
  return TOOLS.filter((tool) => tool.roles.includes(role) || grants.includes(tool.slug));
}
