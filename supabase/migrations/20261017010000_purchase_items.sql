-- Keep the products that make up a single purchase while preserving its shared installment schedule.
alter table public.purchases
  add column if not exists items jsonb not null default '[]'::jsonb;

alter table public.purchases
  add constraint purchases_items_is_array check (jsonb_typeof(items) = 'array');
