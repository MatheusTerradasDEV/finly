-- Recurring movements are charged month by month: each occurrence gets its own payment record,
-- instead of a single status shared by the whole series (which made old months look overdue forever).

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_id_user_key') then
    alter table public.transactions add constraint transactions_id_user_key unique (id, user_id);
  end if;
end;
$$;

create table if not exists public.transaction_payments (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  occurrence_date date not null,
  amount numeric(14,2) not null check (amount > 0),
  paid_at timestamptz not null default now(),
  unique (transaction_id, occurrence_date),
  foreign key (transaction_id, user_id) references public.transactions(id, user_id) on delete cascade
);
create index if not exists transaction_payments_user_date_idx on public.transaction_payments(user_id, occurrence_date);

alter table public.transaction_payments enable row level security;
grant select, insert, update, delete on public.transaction_payments to authenticated;
drop policy if exists "users manage their transaction payments" on public.transaction_payments;
create policy "users manage their transaction payments" on public.transaction_payments for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Recurring movements already marked as paid keep that payment on their first occurrence.
-- This runs before the balance trigger exists, so the balance (already adjusted back then) is not touched again.
insert into public.transaction_payments (transaction_id, user_id, occurrence_date, amount, paid_at)
select id, user_id, transaction_date, amount, coalesce(updated_at, now())
from public.transactions
where recurring and status = 'paid'
on conflict (transaction_id, occurrence_date) do nothing;

-- Paying / reopening one month adjusts the current balance, like the other payment flows.
create or replace function public.apply_transaction_payment_balance() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.transaction_payments;
  v_type public.transaction_type;
  v_sign integer;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;
  select type into v_type from public.transactions where id = v_row.transaction_id;
  -- Parent already gone (series deleted): the money already moved, so the balance stays as is.
  if not found then return v_row; end if;
  v_sign := case when tg_op = 'INSERT' then 1 else -1 end;
  update public.profiles
  set current_balance = current_balance + v_sign * (case when v_type = 'income' then v_row.amount else -v_row.amount end)
  where id = v_row.user_id;
  return v_row;
end;
$$;

drop trigger if exists transaction_payments_balance on public.transaction_payments;
create trigger transaction_payments_balance
after insert or delete on public.transaction_payments
for each row execute function public.apply_transaction_payment_balance();

notify pgrst, 'reload schema';
