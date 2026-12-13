-- Add v0.5.0 benchmark telemetry columns (System RAM peak + FrameGen / LSFG metadata)
ALTER TABLE public.benchmarks
  ADD COLUMN IF NOT EXISTS sys_ram_max_mb DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS framegen_tech TEXT,
  ADD COLUMN IF NOT EXISTS base_fps_avg DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS lsfg_resolution TEXT;

