# Preferred Property and cleaner performance

This document describes the existing implementation. See the [original system design](../../designs/2026-10-05-cleaner-performance-system-design.md) for its historical context.

## Ownership

- [Feature modules](../../../src/features/preferred-property/) own claim and release, the property catalogue operations used across channels, cleaner status, review batches, scoring, and rank-based capacity.
- The [feature routes](../../../src/features/preferred-property/routes.ts) expose status, leaderboard, properties, and claims. The feature's [admin routes](../../../src/features/preferred-property/admin-routes.ts) handle management endpoints. [Assistant tools](../../../src/assistant/tools/) call the same feature operations for reads and confirmed writes.
- [Authentication](../../../src/auth/) owns sessions and credentials. [PostgreSQL infrastructure](../../../src/db/) owns database connections and transaction handling. [Preferred Property's queries and transactions](../../../src/features/preferred-property/postgres.ts) keep claims, ranking, and reviews together.

## Data flow and contracts

1. A review batch changes the active-period scores and ranks. A drop in capacity can release picks above the new slot limit.
2. A claim checks the cleaner’s capacity, property availability, and next free slot. PostgreSQL uses a cleaner-row lock and database constraints to preserve those rules during concurrent claims and changes to rank.
3. The browser refreshes property assignments and ranks through authenticated polling. Local WebSocket consumers also receive change events.
4. Document retrieval uses current database ownership to decide whether a cleaner can access property-specific content. General SOP access is independent of property picks.

When changing these rules, use the [HTTP and WebSocket contracts](../../../spec/), the [PostgreSQL integration tests](../../../integration/postgres/migration.test.ts), and the [Assistant replay](../../../evals/README.md) to check the affected call paths.
