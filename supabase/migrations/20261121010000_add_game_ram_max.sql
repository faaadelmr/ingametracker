-- Add game_ram_max column to sessions for per-game RAM peak sync
alter table sessions
  add column if not exists game_ram_max real;
