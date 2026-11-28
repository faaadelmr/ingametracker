-- Add game completion status and 60s Reviewer Benchmark logs to Supabase Cloud Sync.
-- RLS is enabled with ZERO anon policies; all access goes through verified Edge Functions.

alter table games
  add column if not exists is_completed boolean not null default false,
  add column if not exists completed_at timestamptz;

create table if not exists benchmarks (
  id uuid primary key,
  account_id uuid not null references sync_accounts(id) on delete cascade,
  game_id uuid not null references games(id) on delete cascade,
  device_id uuid references devices(id) on delete set null,
  game_name text not null,
  started_at timestamptz not null,
  duration_s int not null,
  graphics_api text,
  resolution text,
  cpu_name text,
  gpu_name text,
  fps_avg real,
  fps_min real,
  fps_max real,
  fps_low1 real,
  fps_low01 real,
  frametime_avg_ms real,
  cpu_temp_avg real,
  cpu_temp_max real,
  gpu_temp_avg real,
  gpu_temp_max real,
  cpu_power_avg real,
  gpu_power_avg real,
  vram_max_mb real,
  game_ram_max_mb real
);

create index if not exists idx_benchmarks_account on benchmarks(account_id, started_at desc);

alter table benchmarks enable row level security;

drop trigger if exists trg_benchmarks_lock_account on benchmarks;
create trigger trg_benchmarks_lock_account
  before update on benchmarks
  for each row execute function prevent_account_id_change();
