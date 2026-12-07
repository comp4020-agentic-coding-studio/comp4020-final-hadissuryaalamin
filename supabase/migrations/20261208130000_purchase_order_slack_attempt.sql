alter table staycrew.purchase_orders
  add column slack_attempt_id text,
  add column slack_attempt_at timestamptz;
