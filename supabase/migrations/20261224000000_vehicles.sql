-- Veículos (moto e carro): manutenções por quilometragem e débitos (IPVA, licenciamento, multas...).
-- Os débitos são lançamentos comuns ligados ao veículo, então entram em Contas do mês sem duplicar valores.
begin;

create table if not exists public.vehicles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('motorcycle', 'car')),
  name text not null check (length(trim(name)) between 1 and 60),
  plate text check (plate ~ '^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$'),
  renavam text check (renavam ~ '^[0-9]{9,11}$'),
  year integer check (year between 1900 and 2100),
  current_km integer not null default 0 check (current_km between 0 and 9999999),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index if not exists vehicles_user_idx on public.vehicles(user_id, created_at);
drop trigger if exists vehicles_updated_at on public.vehicles;
create trigger vehicles_updated_at before update on public.vehicles for each row execute function public.set_updated_at();

alter table public.transactions add column if not exists vehicle_id uuid;
alter table public.transactions add column if not exists vehicle_charge text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_vehicle_fkey') then
    alter table public.transactions add constraint transactions_vehicle_fkey
      foreign key (vehicle_id, user_id) references public.vehicles(id, user_id) on delete set null (vehicle_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'transactions_vehicle_charge_check') then
    alter table public.transactions add constraint transactions_vehicle_charge_check
      check (vehicle_charge in ('ipva', 'licensing', 'fine', 'insurance', 'other', 'maintenance'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'transactions_id_user_key') then
    alter table public.transactions add constraint transactions_id_user_key unique (id, user_id);
  end if;
end;
$$;
create index if not exists transactions_vehicle_idx on public.transactions(vehicle_id) where vehicle_id is not null;

create table if not exists public.vehicle_maintenances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  vehicle_id uuid not null,
  transaction_id uuid,
  kind text not null check (kind in ('oil', 'filter', 'tires', 'brakes', 'chain', 'battery', 'review', 'other')),
  title text not null check (length(trim(title)) between 1 and 100),
  service_date date not null,
  odometer_km integer not null check (odometer_km between 0 and 9999999),
  cost numeric(14,2) check (cost > 0),
  next_km integer check (next_km between 0 and 9999999),
  next_date date,
  notes text check (length(notes) <= 500),
  created_at timestamptz not null default now(),
  foreign key (vehicle_id, user_id) references public.vehicles(id, user_id) on delete cascade,
  foreign key (transaction_id, user_id) references public.transactions(id, user_id) on delete set null (transaction_id),
  check (next_km is null or next_km > odometer_km),
  check (next_date is null or next_date > service_date)
);
create index if not exists vehicle_maintenances_vehicle_idx on public.vehicle_maintenances(vehicle_id, service_date desc);

alter table public.vehicles enable row level security;
alter table public.vehicle_maintenances enable row level security;
grant select, insert, update, delete on public.vehicles, public.vehicle_maintenances to authenticated;
drop policy if exists "users manage their vehicles" on public.vehicles;
create policy "users manage their vehicles" on public.vehicles for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "users manage their vehicle maintenances" on public.vehicle_maintenances;
create policy "users manage their vehicle maintenances" on public.vehicle_maintenances for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Registra a manutenção, avança o hodômetro e, se pedido, cria a despesa. Tudo ou nada.
create or replace function public.add_vehicle_maintenance(
  p_vehicle_id uuid, p_kind text, p_title text, p_service_date date, p_odometer_km integer,
  p_cost numeric default null, p_next_km integer default null, p_next_date date default null,
  p_notes text default null, p_expense text default 'none', p_category_id uuid default null
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_name text;
  v_transaction_id uuid;
  v_id uuid;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  select name into v_name from public.vehicles where id = p_vehicle_id and user_id = v_user_id for update;
  if not found then raise exception 'Vehicle not found'; end if;
  if p_expense not in ('none', 'pending', 'paid') then raise exception 'Invalid expense option'; end if;

  if p_expense <> 'none' and p_cost > 0 then
    insert into public.transactions (user_id, type, description, amount, transaction_date, category_id, vehicle_id, vehicle_charge)
    values (v_user_id, 'expense', left(trim(p_title) || ' · ' || v_name, 160), round(p_cost, 2), p_service_date, p_category_id, p_vehicle_id, 'maintenance')
    returning id into v_transaction_id;
    -- O gatilho de saldo reage à mudança de status, por isso o pagamento é feito em um segundo passo.
    if p_expense = 'paid' then update public.transactions set status = 'paid' where id = v_transaction_id; end if;
  end if;

  insert into public.vehicle_maintenances (user_id, vehicle_id, transaction_id, kind, title, service_date, odometer_km, cost, next_km, next_date, notes)
  values (v_user_id, p_vehicle_id, v_transaction_id, p_kind, trim(p_title), p_service_date, p_odometer_km, round(p_cost, 2), p_next_km, p_next_date, nullif(trim(p_notes), ''))
  returning id into v_id;
  update public.vehicles set current_km = greatest(current_km, p_odometer_km) where id = p_vehicle_id;
  return v_id;
end;
$$;

-- Débito do veículo, à vista ou em parcelas mensais. Os centavos restantes ficam nas primeiras.
create or replace function public.add_vehicle_charge(
  p_vehicle_id uuid, p_charge text, p_description text, p_total numeric, p_count integer,
  p_first_due date, p_category_id uuid default null
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_name text;
  v_cents bigint := round(p_total * 100)::bigint;
  i integer;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  select name into v_name from public.vehicles where id = p_vehicle_id and user_id = v_user_id;
  if not found then raise exception 'Vehicle not found'; end if;
  if p_count is null or p_count not between 1 and 24 or v_cents is null or v_cents < p_count then raise exception 'Invalid charge amount'; end if;
  for i in 1..p_count loop
    insert into public.transactions (user_id, type, description, amount, transaction_date, category_id, vehicle_id, vehicle_charge)
    values (
      v_user_id, 'expense',
      left(trim(p_description), 90) || ' · ' || v_name || case when p_count > 1 then ' (' || i || '/' || p_count || ')' else '' end,
      ((v_cents / p_count) + case when i <= v_cents % p_count then 1 else 0 end)::numeric / 100,
      (p_first_due + ((i - 1) * interval '1 month'))::date, p_category_id, p_vehicle_id, p_charge
    );
  end loop;
end;
$$;

revoke all on function public.add_vehicle_maintenance(uuid, text, text, date, integer, numeric, integer, date, text, text, uuid) from public;
revoke all on function public.add_vehicle_charge(uuid, text, text, numeric, integer, date, uuid) from public;
grant execute on function public.add_vehicle_maintenance(uuid, text, text, date, integer, numeric, integer, date, text, text, uuid) to authenticated;
grant execute on function public.add_vehicle_charge(uuid, text, text, numeric, integer, date, uuid) to authenticated;

commit;
notify pgrst, 'reload schema';
