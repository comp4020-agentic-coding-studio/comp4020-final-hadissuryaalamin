# Working on StayCrew

Use the [engineering index](docs/README.md) for setup, architecture, and operations. Use the [feature index](docs/features/README.md) and [project workflow](CLAUDE.md) for feature specifications and handoffs.

- Keep business operations with their owning feature. HTTP routes and Assistant tools call those operations so they share the same rules.
- Keep Assistant orchestration in `src/assistant/`. LangGraph lives in `src/assistant/graph.ts`, and web and Slack both call `runAssistant` in `src/assistant/client.ts`.
- Draw every UI icon through `StayCrew.icon(name)` from the set in `public/shell.js` and the [UI icon standard](docs/guides/ui-icons.md). Add a missing icon to the standard's registry first. Mockups use the same shapes.
- Before a workflow step that names a model, preset or tool, run `node scripts/workflow-preflight.ts <step>` and follow the executor gate in [CLAUDE.md](CLAUDE.md). A failing check means stop and ask the user.
- Keep unit tests with their modules, running-server contracts in `spec/`, database tests in `integration/postgres/`, and Assistant evaluations in `evals/`.
- Use `pnpm typecheck` and `pnpm test:unit` for code changes. Use `pnpm check:postgres` for affected database and running-server contracts. Use `pnpm eval --mode replay` for scripted Assistant behavior and `pnpm eval:stage3` for the PostgreSQL and retrieval evaluation.
- Coordinate edits to shared routes, auth, and database migrations in the feature plan when work spans worktrees. Add new schema changes as forward migrations in `supabase/migrations/`.
