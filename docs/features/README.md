# Features

Use this index to find the code and existing design material for a feature. Add a folder with a lowercase, hyphenated name when a feature needs a specification.

| Feature | Implementation | Design and operation |
| --- | --- | --- |
| Preferred Property and cleaner performance | [`src/features/preferred-property/`](../../src/features/preferred-property/) | [Current system design](preferred-property/system-design.md) |
| Team and property administration | [Preferred Property admin routes](../../src/features/preferred-property/admin-routes.ts), [authentication and accounts](../../src/auth/) | [Access control](../decisions/0002-access-control.md) |
| Assistant | [Web routes](../../src/assistant/routes.ts), [`runAssistant`](../../src/assistant/client.ts), [LangGraph](../../src/assistant/graph.ts), [tools](../../src/assistant/tools/), [proposal storage](../../src/assistant/proposal-store.ts) | [Orchestration](../decisions/0010-langgraph-orchestration.md), [action design](../designs/2026-10-08-assistant-actions-design.md) |
| SOPs and property documents | [Retrieval and ingestion logic](../../src/rag/), [knowledge corpus](../../knowledge/) | [Property documents guide](../guides/property-documents.md) |
| Slack | [Webhook and recovery routes](../../src/slack/routes.ts), [account mapping routes](../../src/slack/admin-routes.ts), [worker and jobs](../../src/slack/) | [Slack design](../designs/2026-10-12-slack-integration-design.md), [serverless state](../guides/serverless-state.md) |
| Stocktake | [`src/features/stocktake/`](../../src/features/stocktake/), [`public/stocktake/`](../../public/stocktake/), [private importer](../../scripts/import-stocktake.ts) | [PRD](stocktake/PRD.md), [system design](stocktake/system-design.md), [plan](stocktake/plan.md), [release and operations](stocktake/release.md), [access decision](../decisions/0012-stocktake-access.md) |
| Channel Manager (Channex) | [`src/features/channel-manager/`](../../src/features/channel-manager/), `public/cm-*.html` | [PRD](channel-manager/PRD.md), [system design](channel-manager/system-design.md), [plan](channel-manager/plan.md), [mockups](channel-manager/mockups/README.md), [access decision](../decisions/0013-channel-manager-access.md) |

## Adding a feature to the application

Keep a new business feature under `src/features/<feature-name>/`. Register its Fastify route plugin in [`build-app.ts`](../../src/build-app.ts) when it exposes HTTP endpoints. Feature modules own their domain queries and use the shared PostgreSQL connection and transaction support in [`src/db/`](../../src/db/). If the Assistant needs to act on the feature, add a role-scoped tool that calls its existing operations.

## Feature handoffs

Follow [the project workflow](../../CLAUDE.md) and keep the artifacts together in `docs/features/<feature-name>/`.

| Artifact | Purpose |
| --- | --- |
| `PRD.md` | Approved scope, requirement IDs, acceptance criteria, and open questions |
| `system-design.md` | Feature boundaries, data flow, contracts, and failure cases |
| `plan.md` | Ordered implementation, affected paths, coordination, and verification |
| `mockups/` | UI references and verification screenshots when the change affects the UI |

For an existing feature, link its earlier designs and document verified behavior when modifying it. Write a PRD for new or changed product requirements.
