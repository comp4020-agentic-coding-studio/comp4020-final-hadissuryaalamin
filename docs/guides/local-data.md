# Local data

The repository's `data/` directory holds local runtime state, private configuration, and generated artifacts. Git ignores the entire directory. Scripts create their own subdirectories as needed.

| Location under `data/` | Purpose |
| --- | --- |
| `app.db`, `app.db-wal`, `app.db-shm` | Default local SQLite database and its SQLite-managed companion files |
| `backups/` | Database backups and restore artifacts |
| `import/` | Tab-separated catalogue exports that `pnpm stock:import` reads (client data) |
| `models/` | Downloaded embedding and relevance model cache |
| `evals/` | Generated evaluation reports and retrieval evidence |
| `local-rag/` | Local RAG session state, generated test logins, provider configuration, and optional diagnostics |
| `postgres-tests/` | Disposable PostgreSQL test reports and server logs |
| `production-setup/`, `supabase-setup/` | Local setup records and private service configuration |
| `vercel-preview/`, `stage3-preview/`, `stage3-preview-db/` | Preview preparation, generated packages, fixture state, and verification artifacts |
| `stage3-cloud/` | Local Langfuse configuration and tracing outputs |
| `stage1-checkpoint/`, `stage1-rollout/`, `stage1-source-title-release/`, `stage2-release/`, `stage3-outcomes/`, `stage3-production/` | Release records and working artifacts referenced by local maintenance scripts |
| `stage3-evaluation/` | Evaluation tooling output and CLI test workspace |
| `npm-cache/`, `tooling/` | Local development tooling files |
| `logs/` | Local command output, including refactor and folder-organization verification logs |
| `archive/` | Previous implementation, release, and verification artifacts grouped by their original directory names |

Several scripts and package commands refer to these paths directly. When changing a path, update its producer, consumers, tests, and operating guide together. A stage directory can contain both generated output and private configuration, so review its role before archiving it.

On 1 December 2026, twelve directories of previous artifacts were moved under `archive/`, and eighteen root command logs were moved into `logs/`. The local manifest at `data/archive/organization-2026-12-01.json` records each source and destination, file sizes, and SHA-256 hashes. All 92 moved files were verified after relocation. Database companion files in the archived baseline directory moved together.

Archived receipts can contain absolute paths captured during the original run. Use the organization manifest to locate the corresponding files. Current documentation points to their archived locations. Paths referenced by application code, tracked tooling, or local maintenance scripts were retained during this organization pass.

Use the [SQLite backup guide](sqlite-backup.md) for consistent database snapshots, [local RAG guide](local-rag.md) for session shutdown, and [tracing guide](local-langfuse.md) for local Cloud configuration. Each evaluation run records the report destination it creates. Keep historical reports available when comparing results.

The source SOPs are indexed in [Assistant knowledge sources](../../knowledge/README.md), and tracked engineering records are indexed in [Engineering documentation](../README.md).
