# Local data

The repository's `data/` directory holds local runtime state, private configuration, and generated artifacts. Git ignores the entire directory. Scripts create their own subdirectories as needed.

| Location under `data/` | Purpose |
| --- | --- |
| `app.db`, `app.db-wal`, `app.db-shm` | Default local SQLite database and its SQLite-managed companion files |
| `backups/` | Database backups and restore artifacts |
| `models/` | Downloaded embedding and relevance model cache |
| `evals/` | Generated evaluation reports and retrieval evidence |
| `local-rag/` | Local RAG session state, generated test logins, provider configuration, and optional diagnostics |
| `postgres-tests/` | Disposable PostgreSQL test reports and server logs |
| `production-setup/`, `supabase-setup/` | Local setup records and private service configuration |
| `vercel-preview/`, `stage3-preview/`, `stage3-preview-db/` | Preview preparation, generated packages, fixture state, and verification artifacts |
| `stage3-cloud/` | Local Langfuse configuration and tracing outputs |
| `stage*-release/`, `stage*-rollout/`, and other stage directories | Working artifacts from individual implementation and release sessions |
| `npm-cache/`, `tooling/` | Local development tooling files |
| `*.log` | Local command output, including refactor verification logs |

Several scripts and package commands refer to these paths directly. When changing a path, update its producer, consumers, tests, and operating guide together. A stage directory can contain both generated output and private configuration, so review its role before archiving it.

Use the [SQLite backup guide](sqlite-backup.md) for consistent database snapshots, [local RAG guide](local-rag.md) for session shutdown, and [tracing guide](local-langfuse.md) for local Cloud configuration. Each evaluation run records the report destination it creates. Keep historical reports available when comparing results.

The source SOPs are indexed in [Assistant knowledge sources](../../knowledge/README.md), and tracked engineering records are indexed in [Engineering documentation](../README.md).
