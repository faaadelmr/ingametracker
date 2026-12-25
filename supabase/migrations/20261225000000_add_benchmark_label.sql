-- Add user-defined preset/label to synced benchmarks & lock ownership on updates
ALTER TABLE public.benchmarks
  ADD COLUMN IF NOT EXISTS label TEXT;

DROP TRIGGER IF EXISTS trg_benchmarks_lock_account ON public.benchmarks;
CREATE TRIGGER trg_benchmarks_lock_account
  BEFORE UPDATE ON public.benchmarks
  FOR EACH ROW EXECUTE FUNCTION prevent_account_id_change();
