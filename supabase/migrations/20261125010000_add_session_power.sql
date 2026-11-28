-- Add average CPU & GPU Power (W) to Cloud Sync sessions table.

alter table sessions
  add column if not exists cpu_power_avg real,
  add column if not exists gpu_power_avg real;
