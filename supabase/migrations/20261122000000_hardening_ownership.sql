-- Hardening: prevent any UPDATE (even via service_role upsert) from transferring
-- row ownership across sync accounts, and index rate_limits(window_start) for pruning.

create or replace function prevent_account_id_change()
returns trigger
language plpgsql
as $$
begin
  if new.account_id is distinct from old.account_id then
    raise exception 'Cannot transfer row ownership across accounts'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_devices_lock_account on devices;
create trigger trg_devices_lock_account
  before update on devices
  for each row execute function prevent_account_id_change();

drop trigger if exists trg_hardware_profiles_lock_account on hardware_profiles;
create trigger trg_hardware_profiles_lock_account
  before update on hardware_profiles
  for each row execute function prevent_account_id_change();

drop trigger if exists trg_games_lock_account on games;
create trigger trg_games_lock_account
  before update on games
  for each row execute function prevent_account_id_change();

drop trigger if exists trg_sessions_lock_account on sessions;
create trigger trg_sessions_lock_account
  before update on sessions
  for each row execute function prevent_account_id_change();

create index if not exists idx_rate_limits_window on rate_limits(window_start);
