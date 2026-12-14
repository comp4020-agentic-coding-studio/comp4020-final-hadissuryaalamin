// Pure order arithmetic (task T07, design §6 and PRD §7). The server owns
// these functions; the browser never runs a second formula.
//
//   effective_par = ceil(par × (100 + high_to_pct + cover_pct) / 100)
//   shortage      = max(0, effective_par − shelf − storage − incoming)
//
// Percentages are added, never multiplied. Integer arithmetic keeps the
// ceiling exact, including the maximum valid values.

/** The High TO percentage actually applied: the item's own percentage while
 * the single global switch is on, otherwise 0. A 0% item is never raised. */
export function appliedHighToPct(highToOn: boolean, itemHighToPct: number): number {
  return highToOn ? itemHighToPct : 0;
}

/** ceil(par × (100 + highToPct + coverPct) / 100) without floating point. */
export function effectivePar(par: number, highToPct: number, coverPct: number): number {
  if (!Number.isSafeInteger(par) || par < 0) throw new RangeError("PAR must be a non-negative whole number");
  if (!Number.isSafeInteger(highToPct) || highToPct < 0) throw new RangeError("High TO percentage must be a non-negative whole number");
  if (!Number.isSafeInteger(coverPct) || coverPct < 0) throw new RangeError("Cover percentage must be a non-negative whole number");
  return Math.floor((par * (100 + highToPct + coverPct) + 99) / 100);
}

/** max(0, effectivePar − shelf − storage − incoming). A shortage never goes
 * below zero, so stock above PAR creates no order. */
export function orderQuantity(
  effective: number,
  shelf: number,
  storage: number,
  incoming: number,
): number {
  return Math.max(0, effective - shelf - storage - incoming);
}

export type LineCalculationInput = {
  par: number | null;
  /** The item's own percentage; the caller reads it from the Catalogue. */
  highToPct: number;
  highToOn: boolean;
  /** 0 unless the count date is the effective supplier's cover day. */
  coverPct: number;
  shelf: number | null;
  storage: number | null;
  /** Sum of lines on incoming requests that are not dropped or received. */
  incoming: number;
  hasSupplier: boolean;
};

export type LineCalculationResult = {
  on_hand: number | null;
  high_to_pct: number;
  cover_pct: number;
  effective_par: number | null;
  preview_order: number | null;
  shortage: number | null;
  result: "ok" | "order" | "no_supplier";
  no_par: boolean;
};

/** The count preview and submission share this one calculation. A blank shelf
 * or storage value is unknown, not zero, so on_hand and the order stay null
 * until both are present. An item without a PAR is counted but never ordered
 * automatically. */
export function calculateLine(input: LineCalculationInput): LineCalculationResult {
  const highToPct = appliedHighToPct(input.highToOn, input.highToPct);
  const onHand = input.shelf === null || input.storage === null ? null : input.shelf + input.storage;
  const noPar = input.par === null;
  const effective = input.par === null ? null : effectivePar(input.par, highToPct, input.coverPct);

  const shortage = onHand === null
    ? null
    : effective === null
      ? 0
      : orderQuantity(effective, onHand, 0, input.incoming);
  const previewOrder = shortage;

  const result = previewOrder === null || previewOrder === 0
    ? "ok"
    : input.hasSupplier ? "order" : "no_supplier";

  return {
    on_hand: onHand,
    high_to_pct: highToPct,
    cover_pct: input.coverPct,
    effective_par: effective,
    preview_order: previewOrder,
    shortage,
    result,
    no_par: noPar,
  };
}
