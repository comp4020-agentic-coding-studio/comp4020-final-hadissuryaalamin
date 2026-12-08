/** The `{ name, description, input_schema }` shape the Anthropic SDK's `tools` param expects. */
export interface ToolSchema {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties?: boolean;
  };
}

const EMPTY_INPUT_SCHEMA = { type: "object" as const, properties: {} };

export const SEARCH_MANUALS: ToolSchema = {
  name: "search_manuals",
  description: "Search shared cleaner SOPs using query only. Every signed-in Cleaner/Admin can read them, even without property claims. Do not ask which property: property names are context, not search filters. Documents do not establish live cleaning completion.",
  input_schema: {
    type: "object",
    properties: {
      query: { type: "string", description: "The specific manual question, up to 500 characters." },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

export const GET_MY_STATUS: ToolSchema = {
  name: "get_my_status",
  description: "the current cleaner's own rank, score, claimed properties, and remaining slots.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_LEADERBOARD: ToolSchema = {
  name: "get_leaderboard",
  description: "the full cleaner leaderboard ranked by tier and score.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_PROPERTIES: ToolSchema = {
  name: "get_properties",
  description: "every property and who (if anyone) currently owns it.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_REVIEWS_SUMMARY: ToolSchema = {
  name: "get_reviews_summary",
  description: "this period's review stats: count, how many cleaners reviewed, average stars.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_LOW_STOCK: ToolSchema = {
  name: "get_low_stock",
  description: "Stock items below their par level, taken from the latest finished stocktake of each type (Stock and Capital Linen). Each item shows its par, what was counted and how many are short. It only reports counts someone has finished; it does not count or order anything.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const GET_OPEN_ORDERS: ToolSchema = {
  name: "get_open_orders",
  description: "Stock orders still open: requests sent to Slack and orders that have been placed, newest first. Requested orders show what was asked for; placed orders show only the lines still waiting on a delivery, with ordered, received and outstanding quantities. Read-only.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CLAIM_PROPERTY: ToolSchema = {
  name: "propose_claim_property",
  description:
    "Validate claiming a property for the current cleaner (it must be unclaimed and the cleaner must have a free slot) without claiming it yet. On success this stores a pending proposal the user must separately confirm; on failure it explains why and stores nothing.",
  input_schema: {
    type: "object",
    properties: {
      property_id: { type: "integer", description: "The id of the property to claim." },
    },
    required: ["property_id"],
  },
};

export const PROPOSE_RELEASE_PROPERTY: ToolSchema = {
  name: "propose_release_property",
  description:
    "Validate releasing one of the current cleaner's own claimed properties without releasing it yet. On success this stores a pending proposal the user must separately confirm; on failure it explains why and stores nothing.",
  input_schema: {
    type: "object",
    properties: {
      pick_id: { type: "integer", description: "The id of the pick (claim) to release." },
    },
    required: ["pick_id"],
  },
};

export const PROPOSE_REVIEW_BATCH_FROM_FILE: ToolSchema = {
  name: "propose_review_batch_from_file",
  description:
    "Parse an attached CSV (username,stars) into a review batch, matching usernames against existing cleaners, without submitting it yet. On success this stores a pending proposal the user must separately confirm; it always reads the file the user attached, never a filename or content given in the message text.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CREATE_CLEANERS_FROM_FILE: ToolSchema = {
  name: "propose_create_cleaners_from_file",
  description:
    "Parse an attached CSV (username,password) into a batch of new cleaner accounts, flagging any already-taken usernames, without creating them yet. On success this stores a pending proposal the user must separately confirm; it always reads the file the user attached, never a filename or content given in the message text.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CREATE_PROPERTIES_FROM_FILE: ToolSchema = {
  name: "propose_create_properties_from_file",
  description:
    "Parse an attached CSV (name,address) into a batch of new properties, without creating them yet. On success this stores a pending proposal the user must separately confirm; it always reads the file the user attached, never a filename or content given in the message text.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const PROPOSE_CREATE_CLEANER: ToolSchema = {
  name: "propose_create_cleaner",
  description:
    "Stage a single new cleaner account from a username and password given directly in the conversation (no file needed), without creating it yet. Use this instead of the file-based tool when the user describes just one account in their message.",
  input_schema: {
    type: "object",
    properties: {
      username: { type: "string", description: "The new cleaner's username." },
      password: { type: "string", description: "The new cleaner's password." },
    },
    required: ["username", "password"],
  },
};

export const PROPOSE_CREATE_PROPERTIES: ToolSchema = {
  name: "propose_create_properties",
  description:
    "Stage one or more new properties from name/address pairs given directly in the conversation (no file needed), without creating them yet. Use this instead of the file-based tool when the user describes the properties in their message -- e.g. a numbered range of names sharing a street. Only use an address the user actually gave or confirmed; never invent one -- ask the user for it instead if it's missing.",
  input_schema: {
    type: "object",
    properties: {
      rows: {
        type: "array",
        description: "The properties to create.",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            address: { type: "string" },
          },
          required: ["name", "address"],
        },
      },
    },
    required: ["rows"],
  },
};

export const EXECUTE_PENDING_ACTION: ToolSchema = {
  name: "execute_pending_action",
  description:
    "Carry out the single pending proposal stored for the current user (from a propose_* tool) and clear it. Returns \"Nothing pending to confirm.\" if there isn't one. Only call this after the user has explicitly confirmed the pending action's description.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

export const CANCEL_PENDING_ACTION: ToolSchema = {
  name: "cancel_pending_action",
  description: "Discard the pending proposal stored for the current user without carrying it out.",
  input_schema: EMPTY_INPUT_SCHEMA,
};

/** Which tools exist for each role. This is the role-scoping boundary — see `runTool`. */
export const TOOLS_FOR_ROLE: Record<"cleaner" | "admin", ToolSchema[]> = {
  cleaner: [
    GET_MY_STATUS,
    GET_LEADERBOARD,
    GET_PROPERTIES,
    GET_LOW_STOCK,
    GET_OPEN_ORDERS,
    SEARCH_MANUALS,
    PROPOSE_CLAIM_PROPERTY,
    PROPOSE_RELEASE_PROPERTY,
    EXECUTE_PENDING_ACTION,
    CANCEL_PENDING_ACTION,
  ],
  admin: [
    GET_LEADERBOARD,
    GET_PROPERTIES,
    GET_REVIEWS_SUMMARY,
    GET_LOW_STOCK,
    GET_OPEN_ORDERS,
    SEARCH_MANUALS,
    PROPOSE_REVIEW_BATCH_FROM_FILE,
    PROPOSE_CREATE_CLEANERS_FROM_FILE,
    PROPOSE_CREATE_PROPERTIES_FROM_FILE,
    PROPOSE_CREATE_CLEANER,
    PROPOSE_CREATE_PROPERTIES,
    EXECUTE_PENDING_ACTION,
    CANCEL_PENDING_ACTION,
  ],
};
