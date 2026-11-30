import type { ApplicationDatabase } from "../../db/postgres.ts";
import type { AssistantTelemetry } from "../telemetry.ts";

export interface RunToolContext {
  db: ApplicationDatabase;
  role: "cleaner" | "admin";
  userId: number;
  /** Trusted backend dependency; never populated from messages, history or graph state. */
  telemetry?: AssistantTelemetry;
  /** Captured by the assistant at request start. null forbids same-turn execution. */
  pendingProposalId?: string | null;
  /** Where the request came from, for the audit log. Defaults to "assistant" (the in-app chat). */
  via?: "assistant" | "slack";
  /** The file the user attached to this message, if any. propose_*_from_file
   * tools read this directly -- never model-supplied input -- so a crafted
   * tool-call argument can never substitute its own CSV content. */
  attachedFile?: { name: string; content: string };
}
