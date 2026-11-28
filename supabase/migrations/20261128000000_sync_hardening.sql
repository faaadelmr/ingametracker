-- Cloud Sync Hardening (v0.2.0):
-- 1. Atomic Postgres RPC `check_rate_limit` eliminating read-modify-write race conditions.
-- 2. Deduplicate any pre-existing multi-PC store game duplicates & enforce uniqueness on
--    (account_id, source, source_id) for non-manual store games.

create or replace function check_rate_limit(
  p_key text,
  p_max_requests int,
  p_window_seconds int
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  insert into rate_limits (key, count, window_start)
  values (p_key, 1, now())
  on conflict (key) do update
    set count = case
          when extract(epoch from (now() - rate_limits.window_start)) > p_window_seconds
            then 1
          else rate_limits.count + 1
        end,
        window_start = case
          when extract(epoch from (now() - rate_limits.window_start)) > p_window_seconds
            then now()
          else rate_limits.window_start
        end
  returning count into v_count;

  return v_count <= p_max_requests;
end;
$$;

revoke all on function check_rate_limit(text, int, int) from public;
grant execute on function check_rate_limit(text, int, int) to service_role;

-- Repoint sessions & benchmarks from any pre-existing duplicate store games to the canonical row
with ranked as (
  select
    id,
    first_value(id) over (
      partition by account_id, source, source_id
      order by updated_at asc, id asc
    ) as canonical_id,
    row_number() over (
      partition by account_id, source, source_id
      order by updated_at asc, id asc
    ) as rn
  from games
  where source <> 'manual' and source_id is not null and length(trim(source_id)) > 0
),
dupes as (
  select id, canonical_id from ranked where rn > 1
)
update sessions s
  set game_id = d.canonical_id
  from dupes d
  where s.game_id = d.id;

with ranked as (
  select
    id,
    first_value(id) over (
      partition by account_id, source, source_id
      order by updated_at asc, id asc
    ) as canonical_id,
    row_number() over (
      partition by account_id, source, source_id
      order by updated_at asc, id asc
    ) as rn
  from games
  where source <> 'manual' and source_id is not null and length(trim(source_id)) > 0
),
dupes as (
  select id, canonical_id from ranked where rn > 1
)
update benchmarks b
  set game_id = d.canonical_id
  from dupes d
  where b.game_id = d.id;

with ranked as (
  select
    id,
    row_number() over (
      partition by account_id, source, source_id
      order by updated_at asc, id asc
    ) as rn
  from games
  where source <> 'manual' and source_id is not null and length(trim(source_id)) > 0
)
delete from games
where id in (select id from ranked where rn > 1);

create unique index if not exists idx_games_account_store_unique
  on games(account_id, source, source_id)
  where source <> 'manual' and source_id is not null and length(trim(source_id)) > 0;
