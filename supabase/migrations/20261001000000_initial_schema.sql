-- Personal finance schema. Apply with `supabase db push` or the Supabase SQL editor.
create extension if not exists pgcrypto;

create type public.transaction_type as enum ('income', 'expense');
create type public.transaction_status as enum ('pending', 'paid');
create type public.installment_status as enum ('pending', 'paid');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  current_balance numeric(14,2) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 60),
  icon text not null default 'tag',
  color text not null default '#64748b' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz not null default now(),
  unique (user_id, name),
  unique (id, user_id)
);

create table public.purchases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 160),
  total_amount numeric(14,2) not null check (total_amount > 0),
  installments_count integer not null check (installments_count between 1 and 600),
  installment_amount numeric(14,2) generated always as (round(total_amount / installments_count, 2)) stored,
  category_id uuid,
  first_due_date date not null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id),
  foreign key (category_id, user_id) references public.categories(id, user_id) on delete set null (category_id)
);

create table public.installments (
  id uuid primary key default gen_random_uuid(),
  purchase_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  installment_number integer not null check (installment_number > 0),
  total_installments integer not null check (total_installments > 0),
  amount numeric(14,2) not null check (amount > 0),
  due_date date not null,
  status public.installment_status not null default 'pending',
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  unique (purchase_id, installment_number),
  foreign key (purchase_id, user_id) references public.purchases(id, user_id) on delete cascade,
  check (installment_number <= total_installments),
  check ((status = 'paid') = (paid_at is not null))
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type public.transaction_type not null,
  description text not null check (length(trim(description)) between 1 and 160),
  amount numeric(14,2) not null check (amount > 0),
  transaction_date date not null,
  category_id uuid,
  status public.transaction_status not null default 'pending',
  recurring boolean not null default false,
  recurrence_interval text check (recurrence_interval in ('weekly', 'monthly', 'yearly')),
  recurrence_end_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (category_id, user_id) references public.categories(id, user_id) on delete set null (category_id),
  check ((recurring = false) or recurrence_interval is not null)
);

create index installments_user_due_date_idx on public.installments(user_id, due_date);
create index installments_purchase_idx on public.installments(purchase_id);
create index transactions_user_date_idx on public.transactions(user_id, transaction_date);
create index purchases_user_created_idx on public.purchases(user_id, created_at desc);
create index categories_user_name_idx on public.categories(user_id, name);

create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name'))
  on conflict (id) do nothing;
  insert into public.categories (user_id, name, icon, color) values
    (new.id, 'Alimentação', 'utensils', '#f97316'),
    (new.id, 'Transporte', 'car', '#0ea5e9'),
    (new.id, 'Entretenimento', 'clapperboard', '#a855f7'),
    (new.id, 'Assinaturas', 'repeat', '#6366f1'),
    (new.id, 'Casa', 'house', '#14b8a6'),
    (new.id, 'Saúde', 'heart-pulse', '#ef4444'),
    (new.id, 'Outros', 'tag', '#64748b')
  on conflict (user_id, name) do nothing;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

create function public.set_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end;
$$;
create trigger profiles_updated_at before update on public.profiles for each row execute function public.set_updated_at();
create trigger purchases_updated_at before update on public.purchases for each row execute function public.set_updated_at();
create trigger transactions_updated_at before update on public.transactions for each row execute function public.set_updated_at();

create function public.set_installment_paid_at() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'paid' and old.status <> 'paid' then new.paid_at = now();
  elsif new.status = 'pending' then new.paid_at = null;
  end if;
  return new;
end;
$$;
create trigger installments_paid_at before update of status on public.installments for each row execute function public.set_installment_paid_at();

-- Atomic, cent-accurate purchase creation: remainder cents are assigned to early installments.
create function public.create_purchase_with_installments(
  p_name text, p_total_amount numeric, p_installments_count integer, p_first_due_date date,
  p_category_id uuid default null, p_notes text default null
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_purchase_id uuid;
  v_total_cents bigint;
  v_base_cents bigint;
  v_remainder bigint;
  i integer;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_total_amount <= 0 or p_installments_count < 1 or p_installments_count > 600 then
    raise exception 'Invalid purchase amount or installment count';
  end if;
  if round(p_total_amount * 100)::bigint < p_installments_count then
    raise exception 'The amount must be at least one cent per installment';
  end if;
  if p_category_id is not null and not exists (
    select 1 from public.categories c where c.id = p_category_id and c.user_id = v_user_id
  ) then raise exception 'Category not found'; end if;

  insert into public.purchases(user_id, name, total_amount, installments_count, category_id, first_due_date, notes)
  values (v_user_id, trim(p_name), round(p_total_amount, 2), p_installments_count, p_category_id, p_first_due_date, p_notes)
  returning id into v_purchase_id;

  v_total_cents := round(p_total_amount * 100)::bigint;
  v_base_cents := v_total_cents / p_installments_count;
  v_remainder := v_total_cents % p_installments_count;
  for i in 1..p_installments_count loop
    insert into public.installments(purchase_id, user_id, installment_number, total_installments, amount, due_date)
    values (
      v_purchase_id, v_user_id, i, p_installments_count,
      ((v_base_cents + case when i <= v_remainder then 1 else 0 end)::numeric / 100),
      (p_first_due_date + ((i - 1) * interval '1 month'))::date
    );
  end loop;
  return v_purchase_id;
end;
$$;

alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.purchases enable row level security;
alter table public.installments enable row level security;
alter table public.transactions enable row level security;

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.profiles, public.categories, public.purchases, public.installments, public.transactions to authenticated;

create policy "profiles are private" on public.profiles for all to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy "users manage their categories" on public.categories for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "users manage their purchases" on public.purchases for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "users manage their installments" on public.installments for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "users manage their transactions" on public.transactions for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on function public.create_purchase_with_installments(text, numeric, integer, date, uuid, text) from public;
grant execute on function public.create_purchase_with_installments(text, numeric, integer, date, uuid, text) to authenticated;
