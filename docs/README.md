# Engineering documentation

Use this directory for developing, operating, and reviewing StayCrew. The assistant's source material is indexed in [Knowledge corpus](../knowledge/README.md). Local databases, caches, configuration, and generated reports are described in [Local data](guides/local-data.md).

## Development and operations

| Task | Guide |
| --- | --- |
| Understand the architecture, evaluation, and local setup | [Technical overview and developer setup](technical-overview.md) |
| Run local document retrieval | [Local RAG](guides/local-rag.md) |
| Configure and inspect assistant tracing | [Local Langfuse](guides/local-langfuse.md) |
| Work with PostgreSQL | [PostgreSQL](guides/postgresql.md) |
| Configure the hosted database | [Supabase setup](guides/supabase-setup.md) |
| Understand document ingestion and access | [Property documents and SOP retrieval](guides/property-documents.md) |
| Understand proposals, jobs, and cross-instance state | [Serverless state](guides/serverless-state.md) |
| Verify a Preview deployment | [Vercel Preview](guides/vercel-preview.md) |
| Draw or add UI icons | [UI icon standard](guides/ui-icons.md) |
| Release or recover Production | [Production cutover](guides/production-cutover.md) |
| Operate Stocktake: import, storage, purge and release | [Stocktake release](features/stocktake/release.md) |
| Back up and restore SQLite | [SQLite backups](guides/sqlite-backup.md) |
| Find local runtime files and generated reports | [Local data](guides/local-data.md) |

## Plans and designs

- [Feature index and specification workflow](features/README.md)
- [Product roadmap](plans/plan.md)
- [Independent hosting migration plan](plans/migration.md)
- [Completed code refactor and verification](plans/refactor-plan.md)
- [Original feature designs](designs/)

## Client licensing and pilot

- [Proprietary software notice](../LICENSE)
- [Software licence and pilot services agreement draft](client/pilot-agreement.md)

## Decisions and evidence

| Directory | Contents |
| --- | --- |
| [decisions/](decisions/) | Architecture decisions and their rationale |
| [migrations/](migrations/) | Dated migration and release records |
| [checkpoints/](checkpoints/) | Verification findings and implementation milestones |
| [baselines/](baselines/) | Recorded application and assistant baselines |
| [backups/](backups/) | Backup provenance and restore evidence |

Evaluation datasets, runners, and published reports have their own [evaluation index](../evals/README.md).
