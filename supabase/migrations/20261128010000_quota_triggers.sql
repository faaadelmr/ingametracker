-- Atomic per-account quota enforcement eliminating check-then-insert race conditions
-- on devices (5), sessions (50,000), and benchmarks (10,000).

create or replace function enforce_device_quota()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('igt_devices:' || new.account_id::text));
  select count(*) into v_count from devices where account_id = new.account_id;
  if v_count >= 5 then
    raise exception 'Device limit reached for this sync account' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_devices_enforce_quota on devices;
create trigger trg_devices_enforce_quota
  before insert on devices
  for each row execute function enforce_device_quota();

create or replace function enforce_session_quota()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('igt_sessions:' || new.account_id::text));
  select count(*) into v_count from sessions where account_id = new.account_id;
  if v_count >= 50000 then
    raise exception 'Account session quota exceeded' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_sessions_enforce_quota on sessions;
create trigger trg_sessions_enforce_quota
  before insert on sessions
  for each row execute function enforce_session_quota();

create or replace function enforce_benchmark_quota()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_count int;
begin
  perform pg_advisory_xact_lock(hashtext('igt_benchmarks:' || new.account_id::text));
  select count(*) into v_count from benchmarks where account_id = new.account_id;
  if v_count >= 10000 then
    raise exception 'Account benchmark quota exceeded' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_benchmarks_enforce_quota on benchmarks;
create trigger trg_benchmarks_enforce_quota
  before insert on benchmarks
  for each row execute function enforce_benchmark_quota();
