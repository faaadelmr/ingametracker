-- IGT (In Game Tracker) — Supabase Postgres schema
-- All tables have RLS enabled with NO anon policies.
-- All client requests go through Edge Functions using service_role.

create table if not exists sync_accounts (
  id uuid primary key default gen_random_uuid(),
  code_hash text unique not null,
  created_at timestamptz not null default now(),
  last_active_at timestamptz not null default now()
);

create table if not exists devices (
  id uuid primary key,
  account_id uuid not null references sync_accounts(id) on delete cascade,
  secret_hash text not null,
  name text not null,
  last_seen timestamptz not null default now()
);

create index if not exists idx_devices_account on devices(account_id);

create table if not exists hardware_profiles (
  id uuid primary key,
  account_id uuid not null references sync_accounts(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  cpu_name text not null,
  cpu_cores int,
  cpu_threads int,
  gpu_name text not null,
  gpu_vendor text,
  gpu_vram_mb int,
  gpu_driver text,
  ram_total_mb int,
  ram_speed_mhz int,
  os_build text,
  fingerprint text not null,
  first_seen timestamptz not null,
  unique (account_id, fingerprint)
);

create table if not exists games (
  id uuid primary key,
  account_id uuid not null references sync_accounts(id) on delete cascade,
  source text not null,
  source_id text,
  name text not null,
  install_size bigint default 0,
  is_favorite boolean not null default false,
  is_hidden boolean not null default false,
  cover_url text,
  updated_at timestamptz not null default now()
);

create index if not exists idx_games_account on games(account_id);

create table if not exists sessions (
  id uuid primary key,
  account_id uuid not null references sync_accounts(id) on delete cascade,
  game_id uuid not null references games(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  hardware_profile_id uuid references hardware_profiles(id) on delete set null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  duration_s int not null,
  active_s int not null,
  fps_avg real,
  fps_min real,
  fps_max real,
  fps_low1 real,
  fps_low01 real,
  cpu_avg real,
  cpu_max real,
  gpu_avg real,
  gpu_max real,
  cpu_temp_max real,
  gpu_temp_max real,
  ram_max real,
  vram_max real,
  resolution text,
  refresh_hz int
);

create index if not exists idx_sessions_account on sessions(account_id);
create index if not exists idx_sessions_game on sessions(game_id);

create table if not exists rate_limits (
  key text primary key,
  count int not null default 1,
  window_start timestamptz not null default now()
);

-- Enable RLS on all tables with ZERO anon policies
alter table sync_accounts enable row level security;
alter table devices enable row level security;
alter table hardware_profiles enable row level security;
alter table games enable row level security;
alter table sessions enable row level security;
alter table rate_limits enable row level security;
