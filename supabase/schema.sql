-- TOKYO - Crepes & Shawarma
-- Supabase PostgreSQL Schema & Row Level Security Policies
-- Apply in Supabase SQL Editor when connecting SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY

create table if not exists public.store_settings (
  id text primary key default 'default',
  is_open boolean not null default true,
  open_time text not null default '12:00 PM',
  close_time text not null default '02:00 AM',
  customer_note text not null default '',
  delivery_fee numeric(10, 2) not null default 25,
  baseline_reset_at timestamptz null,
  admin_pin_hash text null,
  updated_at timestamptz not null default now()
);

insert into public.store_settings (id, is_open, open_time, close_time, customer_note, delivery_fee)
values ('default', true, '12:00 PM', '02:00 AM', '', 25)
on conflict (id) do nothing;

create table if not exists public.orders (
  order_code text primary key,
  customer_name text not null,
  customer_phone text not null,
  delivery_address text not null,
  delivery_notes text not null default '',
  payment_method text not null,
  sender_wallet_phone text not null default '',
  receipt_image text null,
  items jsonb not null default '[]'::jsonb,
  subtotal numeric(10, 2) not null default 0,
  delivery_fee numeric(10, 2) not null default 0,
  grand_total numeric(10, 2) not null default 0,
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'finished', 'rejected')),
  is_paid boolean not null default false,
  rejection_reason text not null default '',
  is_archived boolean not null default false,
  is_deleted_from_archive boolean not null default false,
  created_at timestamptz not null default now(),
  completed_at timestamptz null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_orders_active_created
  on public.orders (is_deleted_from_archive, is_archived, created_at desc);

create index if not exists idx_orders_status_completed
  on public.orders (status, completed_at desc)
  where is_deleted_from_archive = false;

alter table public.store_settings enable row level security;
alter table public.orders enable row level security;

-- Public read access to non-sensitive store settings (service_role bypasses RLS for admin writes)
drop policy if exists "Public can read store settings" on public.store_settings;
create policy "Public can read store settings"
  on public.store_settings
  for select
  to anon, authenticated
  using (id = 'default');

-- Restrict direct anonymous table mutation; all order writes & admin ops go through Express server with service_role key
drop policy if exists "Service role manages orders" on public.orders;
create policy "Service role manages orders"
  on public.orders
  for all
  to service_role
  using (true)
  with check (true);
