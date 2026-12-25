-- Add per-second telemetry JSON to synced benchmarks (capped at 96 KB by Edge Function)
ALTER TABLE public.benchmarks
  ADD COLUMN IF NOT EXISTS samples_json TEXT;
