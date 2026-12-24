-- Purchase history support:
-- * guarantees the `items` column exists (safe to re-run if 20261017010000 was already applied);
-- * saves the purchase, its products and its installment schedule in a single database transaction.
-- Finished purchases are no longer deleted: a purchase whose installments are all paid is shown in the history.

alter table public.purchases
  add column if not exists items jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'purchases_items_is_array') then
    alter table public.purchases add constraint purchases_items_is_array check (jsonb_typeof(items) = 'array');
  end if;
end;
$$;

create index if not exists installments_purchase_status_idx on public.installments(purchase_id, status);

create or replace function public.create_purchase_with_items(
  p_name text, p_total_amount numeric, p_installments_count integer, p_first_due_date date,
  p_category_id uuid default null, p_notes text default null, p_items jsonb default '[]'::jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_purchase_id uuid;
begin
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then raise exception 'Invalid purchase items'; end if;
  v_purchase_id := public.create_purchase_with_installments(p_name, p_total_amount, p_installments_count, p_first_due_date, p_category_id, p_notes);
  update public.purchases set items = coalesce(p_items, '[]'::jsonb) where id = v_purchase_id;
  return v_purchase_id;
end;
$$;

create or replace function public.update_purchase_with_items(
  p_purchase_id uuid, p_name text, p_total_amount numeric, p_installments_count integer,
  p_first_due_date date, p_category_id uuid default null, p_notes text default null, p_items jsonb default '[]'::jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if jsonb_typeof(coalesce(p_items, '[]'::jsonb)) <> 'array' then raise exception 'Invalid purchase items'; end if;
  perform public.update_purchase_with_installments(p_purchase_id, p_name, p_total_amount, p_installments_count, p_first_due_date, p_category_id, p_notes);
  update public.purchases set items = coalesce(p_items, '[]'::jsonb) where id = p_purchase_id and user_id = auth.uid();
end;
$$;

revoke all on function public.create_purchase_with_items(text, numeric, integer, date, uuid, text, jsonb) from public;
grant execute on function public.create_purchase_with_items(text, numeric, integer, date, uuid, text, jsonb) to authenticated;
revoke all on function public.update_purchase_with_items(uuid, text, numeric, integer, date, uuid, text, jsonb) from public;
grant execute on function public.update_purchase_with_items(uuid, text, numeric, integer, date, uuid, text, jsonb) to authenticated;

notify pgrst, 'reload schema';
