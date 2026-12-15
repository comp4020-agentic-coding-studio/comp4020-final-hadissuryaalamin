// Structured Channel Manager failures (system-design.md §7.3). Operations throw
// these and the route module translates them into `{ error, code, ...details }`
// once. HTTP 401 and 403 keep the application's existing responses and are
// produced by the role guard before an operation runs.

export type InvalidInputField = { field: string; message: string };

export const CHANNEL_MANAGER_ERROR_STATUS = {
  invalid_input: 400,
  property_not_found: 404,
  booking_not_found: 404,
  block_not_found: 404,
  booking_conflict: 409,
  block_conflict: 409,
  name_taken: 409,
  already_connected: 409,
  property_not_connected: 422,
  channex_upstream_error: 502,
  channel_manager_unavailable: 503,
  channex_unconfigured: 503,
} as const;

export type ChannelManagerErrorCode = keyof typeof CHANNEL_MANAGER_ERROR_STATUS;

export const CHANNEL_MANAGER_ERROR_MESSAGE: Record<ChannelManagerErrorCode, string> = {
  invalid_input: "The request is not valid.",
  property_not_found: "The property was not found.",
  booking_not_found: "The booking was not found.",
  block_not_found: "The block was not found.",
  booking_conflict: "These dates overlap an existing booking.",
  block_conflict: "These dates overlap another block.",
  name_taken: "That username is already in use.",
  already_connected: "That Channex property is already linked to another property.",
  property_not_connected: "This property is not connected to Channex.",
  channex_upstream_error: "Channex did not accept the request.",
  channel_manager_unavailable: "Channel Manager needs PostgreSQL, which is not available.",
  channex_unconfigured: "Channex is not configured.",
};

export type ChannelManagerErrorBody = { error: string; code: ChannelManagerErrorCode } & Record<string, unknown>;

export class ChannelManagerError extends Error {
  readonly code: ChannelManagerErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;

  constructor(
    code: ChannelManagerErrorCode,
    details: Record<string, unknown> = {},
    message: string = CHANNEL_MANAGER_ERROR_MESSAGE[code],
  ) {
    super(message);
    this.name = "ChannelManagerError";
    this.code = code;
    this.status = CHANNEL_MANAGER_ERROR_STATUS[code];
    this.details = details;
  }
}

/** A direct-operation refusal. HTTP routes have already produced 403 through
 * the role guard; Slack, the Assistant and tests call the same operations
 * without HTTP, so the operation still refuses the actor itself. */
export class ChannelManagerAccessError extends Error {
  readonly required: readonly string[];

  constructor(required: readonly string[]) {
    super("This action is not allowed for the current role.");
    this.name = "ChannelManagerAccessError";
    this.required = required;
  }
}

export function isChannelManagerError(error: unknown): error is ChannelManagerError {
  return error instanceof ChannelManagerError;
}

export function isChannelManagerAccessError(error: unknown): error is ChannelManagerAccessError {
  return error instanceof ChannelManagerAccessError;
}

export function toChannelManagerErrorBody(error: ChannelManagerError): ChannelManagerErrorBody {
  // Details first so the canonical `error` and `code` always win.
  return { ...error.details, error: error.message, code: error.code };
}

export function invalidInputError(issues: readonly { path: readonly PropertyKey[]; message: string }[]): ChannelManagerError {
  const fields: InvalidInputField[] = issues.map((issue) => ({
    field: issue.path.map(String).join("."),
    message: issue.message,
  }));
  return new ChannelManagerError("invalid_input", { fields });
}
