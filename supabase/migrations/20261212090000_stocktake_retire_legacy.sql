-- The client approved dropping the old Stocktake tables on 12 December 2026;
-- all of it was test data, so no backup is taken here. Child tables first.
-- No CASCADE: an unexpected dependent object stops this migration instead of
-- being deleted with the table.
drop table if exists staycrew.delivery_lines;
drop table if exists staycrew.deliveries;
drop table if exists staycrew.purchase_order_lines;
drop table if exists staycrew.purchase_orders;
drop table if exists staycrew.stock_counts;
drop table if exists staycrew.stocktake_sessions;
drop table if exists staycrew.soiled_linen_reports;
drop table if exists staycrew.stock_items;
drop table if exists staycrew.tool_access;
