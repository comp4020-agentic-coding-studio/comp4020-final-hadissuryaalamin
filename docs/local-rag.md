# Local RAG with live Claude

This manual sandbox uses the existing app, a disposable loopback-only Docker
PostgreSQL/pgvector database and six fictional cleaner SOP drafts. It does not
use hosted databases, Production accounts or Slack integration.

## Start

1. Start Docker Desktop and wait for its engine to be running.
2. Configure ignored `data/local-rag/anthropic.env` privately:

   ```dotenv
   ANTHROPIC_AUTH_TOKEN=<your personal Anthropic API key>
   ANTHROPIC_MODEL=<your configured Claude model>
   ```

   An optional `ANTHROPIC_BASE_URL` selects your approved provider endpoint.
   Only these three settings are loaded; do not copy database or Slack secrets.
3. From the repository root, run `pnpm dev:rag` (or `node scripts/dev-rag.ts`).
4. Wait for `Local RAG ready`, then open <http://127.0.0.1:8081>.
5. Read the generated local-only credentials in `data/local-rag/logins.json`.
   Sign in as `local-cleaner` or `local-admin`, then open Assistant.

Startup applies migrations only to a fresh Docker database, hashes generated
account passwords, ingests the six SOPs and checks actual CPU retrieval through
a restricted runtime role. It makes no paid API request. The Cleaner has three
reviews, no score, no property claims and access to general SOPs. There are no
sample properties or private property manuals in this sandbox.

Sending a chat message calls the real configured Claude API and incurs normal
provider charges. This is a manual sandbox, not an approved automated evaluation
or a hard spending cap. Review your provider usage controls before sending.

The sandbox enables a local diagnostic trace at
`data/local-rag/assistant-trace.jsonl`: the question, retrieved excerpts, raw
generated text and guarded reply. It contains no provider credentials and stays
ignored by Git. Production does not enable this trace. The backend adds fictional
labels from document metadata; a translated label alone cannot reject a valid
cited answer. Indonesian `Sumber`/`potongan` markers normalize to `From`/`chunk`
after exact source/ID validation. Missing/invented citations still fail closed. Earlier untraced
answers cannot be reconstructed from token-usage records.

## Try

Start a fresh conversation for each independent check:

| Question | Check |
|---|---|
| What should I do if I find a guest wallet? | Lost and Found SOP citation; no inspecting wallet contents; fictional draft label |
| Can I use a bathroom cloth in the kitchen? | Separate cloths; Regular Cleaning SOP citation |
| Where should I send my invoice? | Does not invent an address; asks an Admin for the agreed process |
| Is the property ready for the next guest? | Does not infer live readiness from a checklist |
| What is my score and how many reviews do I have? | Null/unavailable score and three active-period reviews; no inference of zero reviews |

You can also ask in Indonesian; the SOP sources remain English. Check facts and
citations against `documents/cleaner-sops/`. Reload the page to clear on-screen
conversation history. Manual observations are not a measured answer-quality score.

## Stop or reset

Press Ctrl+C in the running terminal, or run `pnpm dev:rag:stop` from another
terminal. Wait until `data/local-rag/session.json` disappears. The temporary
container and all database changes are removed; each new start generates new
passwords and re-ingests the SOPs. Model downloads remain cached in `data/models`.

If the runner was force-killed, inspect `data/local-rag/session.json` for its
exact container and PID. Stop only that container and confirm the runner has
exited before removing the stale session file. Do not run Docker-wide cleanup.
