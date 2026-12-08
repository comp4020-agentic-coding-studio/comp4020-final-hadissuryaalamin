import type { StocktakeType } from "./catalogue.ts";

const timezone = "Australia/Sydney";
const schedule: Partial<Record<string, { type: StocktakeType; beforeHour?: number }>> = {
  Mon: { type: "stock" },
  Tue: { type: "capital_linen", beforeHour: 11 },
  Wed: { type: "stock" },
  Thu: { type: "stock" },
};
const clock = new Intl.DateTimeFormat("en-AU", { timeZone: timezone, weekday: "short", hour: "2-digit", hourCycle: "h23" });
const hourLabel = new Intl.DateTimeFormat("en-AU", { timeZone: "UTC", hour: "numeric", hour12: true });

export function scheduledStocktake(now = new Date()): { type: StocktakeType; before?: string } | null {
  const parts = clock.formatToParts(now);
  const day = parts.find((part) => part.type === "weekday")!.value;
  const hour = Number(parts.find((part) => part.type === "hour")!.value);
  const entry = schedule[day];
  if (!entry) return null;
  const { beforeHour, type } = entry;
  if (beforeHour === undefined) return { type };
  if (hour >= beforeHour) return null;
  return { type, before: hourLabel.format(Date.UTC(2000, 0, 1, beforeHour)) };
}
