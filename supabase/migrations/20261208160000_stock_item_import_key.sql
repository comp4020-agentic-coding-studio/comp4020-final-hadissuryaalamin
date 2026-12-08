alter table staycrew.stock_items add column import_key text;
create unique index stock_items_import_key_idx on staycrew.stock_items (import_key);
