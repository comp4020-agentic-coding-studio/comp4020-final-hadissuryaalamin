// Structured Stocktake failures (contracts.md §5). Operations throw these and
// route modules translate them into `{ error, code, ...details }` once. HTTP
// 401 and 403 keep the application's existing responses and are produced by
// the role guard before an operation runs.

import type { InvalidInputField } from "./types.ts";

export const STOCKTAKE_ERROR_STATUS = {
  invalid_input: 400,
  not_found: 404,
  request_replaced: 409,
  already_decided: 409,
  not_incoming: 409,
  line_finished: 409,
  count_submitted: 409,
  count_discarded: 409,
  cannot_discard: 409,
  image_unavailable: 409,
  line_changed: 409,
  name_taken: 409,
  image_too_large: 413,
  image_type: 415,
  count_empty: 422,
  count_incomplete: 422,
  supplier_required: 422,
  no_lines_left: 422,
  stocktake_unavailable: 503,
  image_storage_unavailable: 503,
} as const;

export type StocktakeErrorCode = keyof typeof STOCKTAKE_ERROR_STATUS;

export const STOCKTAKE_ERROR_MESSAGE: Record<StocktakeErrorCode, string> = {
  invalid_input: "The request is not valid.",
  not_found: "The requested record was not found.",
  request_replaced: "A newer count replaced this request.",
  already_decided: "This request has already been decided.",
  not_incoming: "This request is not incoming.",
  line_finished: "That line is already finished.",
  count_submitted: "This count has already been submitted.",
  count_discarded: "This count has been discarded.",
  cannot_discard: "This count cannot be discarded.",
  image_unavailable: "That image cannot be used.",
  line_changed: "This line changed since you loaded it.",
  name_taken: "That name is already in use.",
  image_too_large: "The image is larger than 4 MB.",
  image_type: "The image must be a complete JPEG.",
  count_empty: "This count has no items.",
  count_incomplete: "This count is not ready to submit.",
  supplier_required: "The Admin must assign a supplier first.",
  no_lines_left: "At least one line must remain.",
  stocktake_unavailable: "Stocktake needs PostgreSQL, which is not available.",
  image_storage_unavailable: "Image storage is not available.",
};

export type StocktakeErrorBody = { error: string; code: StocktakeErrorCode } & Record<string, unknown>;

export class StocktakeError extends Error {
  readonly code: StocktakeErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(
    code: StocktakeErrorCode,
    details: Record<string, unknown> = {},
    message: string = STOCKTAKE_ERROR_MESSAGE[code],
  ) {
    super(message);
    this.name = "StocktakeError";
    this.code = code;
    this.status = STOCKTAKE_ERROR_STATUS[code];
    this.details = details;
  }
}

/** A direct-operation refusal. HTTP routes have already produced 403 through
 * the role guard; Slack, Expenses and tests call the same operations without
 * HTTP, so the operation still refuses the actor itself. */
export class StocktakeAccessError extends Error {
  readonly required: readonly string[];

  constructor(required: readonly string[]) {
    super("This action is not allowed for the current role.");
    this.name = "StocktakeAccessError";
    this.required = required;
  }
}

export function isStocktakeError(error: unknown): error is StocktakeError {
  return error instanceof StocktakeError;
}

export function isStocktakeAccessError(error: unknown): error is StocktakeAccessError {
  return error instanceof StocktakeAccessError;
}

export function toStocktakeErrorBody(error: StocktakeError): StocktakeErrorBody {
  // Spread details first so the canonical `error` and `code` always win, while
  // nonreserved detail fields still reach the response (contracts.md §8).
  return { ...error.details, error: error.message, code: error.code };
}

export function invalidInputError(issues: readonly { path: readonly PropertyKey[]; message: string }[]): StocktakeError {
  const fields: InvalidInputField[] = issues.map((issue) => ({
    field: issue.path.map(String).join("."),
    message: issue.message,
  }));
  return new StocktakeError("invalid_input", { fields });
}
