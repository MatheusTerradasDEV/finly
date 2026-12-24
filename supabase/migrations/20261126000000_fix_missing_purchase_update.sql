-- Fix: some databases never received 20261001010000_balance_and_purchase_updates.sql, so
-- update_purchase_with_items failed with "function public.update_purchase_with_installments(...) does not exist".
-- This re-applies that migration idempotently (safe to run whether or not it was applied before).

create or replace function public.apply_transaction_balance() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_delta numeric(14,2);
begin
  if old.status is not distinct from new.status then return new; end if;
  if new.type = 'income' then
    v_delta := case when new.status = 'paid' then new.amount else -new.amount end;
  else
    v_delta := case when new.status = 'paid' then -new.amount else new.amount end;
  end if;
  update public.profiles set current_balance = current_balance + v_delta where id = new.user_id;
  return new;
end;
$$;
drop trigger if exists transactions_balance_after_status_change on public.transactions;
create trigger transactions_balance_after_status_change
after update of status on public.transactions
for each row execute function public.apply_transaction_balance();

create or replace function public.apply_installment_balance() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_delta numeric(14,2);
begin
  if old.status is not distinct from new.status then return new; end if;
  v_delta := case when new.status = 'paid' then -new.amount else new.amount end;
  update public.profiles set current_balance = current_balance + v_delta where id = new.user_id;
  return new;
end;
$$;
drop trigger if exists installments_balance_after_status_change on public.installments;
create trigger installments_balance_after_status_change
after update of status on public.installments
for each row execute function public.apply_installment_balance();

-- Editing a purchase and rebuilding its schedule is one database transaction.
create or replace function public.update_purchase_with_installments(
  p_purchase_id uuid, p_name text, p_total_amount numeric, p_installments_count integer,
  p_first_due_date date, p_category_id uuid default null, p_notes text default null
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_total_cents bigint;
  v_base_cents bigint;
  v_remainder bigint;
  i integer;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_total_amount <= 0 or p_installments_count < 1 or p_installments_count > 600
     or round(p_total_amount * 100)::bigint < p_installments_count then
    raise exception 'Invalid purchase amount or installment count';
  end if;
  if not exists (select 1 from public.purchases where id = p_purchase_id and user_id = v_user_id for update) then
    raise exception 'Purchase not found';
  end if;
  if exists (select 1 from public.installments where purchase_id = p_purchase_id and user_id = v_user_id and status = 'paid') then
    raise exception 'Reopen paid installments before editing this purchase';
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.categories where id = p_category_id and user_id = v_user_id
  ) then raise exception 'Category not found'; end if;

  update public.purchases
  set name = trim(p_name), total_amount = round(p_total_amount, 2), installments_count = p_installments_count,
      category_id = p_category_id, first_due_date = p_first_due_date, notes = p_notes
  where id = p_purchase_id and user_id = v_user_id;
  delete from public.installments where purchase_id = p_purchase_id and user_id = v_user_id;

  v_total_cents := round(p_total_amount * 100)::bigint;
  v_base_cents := v_total_cents / p_installments_count;
  v_remainder := v_total_cents % p_installments_count;
  for i in 1..p_installments_count loop
    insert into public.installments(purchase_id, user_id, installment_number, total_installments, amount, due_date)
    values (
      p_purchase_id, v_user_id, i, p_installments_count,
      ((v_base_cents + case when i <= v_remainder then 1 else 0 end)::numeric / 100),
      (p_first_due_date + ((i - 1) * interval '1 month'))::date
    );
  end loop;
end;
$$;

revoke all on function public.update_purchase_with_installments(uuid, text, numeric, integer, date, uuid, text) from public;
grant execute on function public.update_purchase_with_installments(uuid, text, numeric, integer, date, uuid, text) to authenticated;

notify pgrst, 'reload schema';
