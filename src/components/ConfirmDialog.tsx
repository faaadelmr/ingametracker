import { useEffect } from "react";
import { AlertTriangle, HelpCircle, X } from "lucide-react";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export default function ConfirmDialog({
  open,
  title,
  message,
  detail,
  confirmLabel,
  cancelLabel,
  tone = "primary",
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const isDanger = tone === "danger";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={() => {
        if (!busy) onCancel();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="igt-confirm-title"
    >
      <div
        className="igt-panel w-full max-w-md p-5"
        style={{ boxShadow: "var(--shadow-elevated)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                isDanger
                  ? "border-red-500/30 bg-red-500/10 text-[var(--signal-danger)]"
                  : "border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent-ink)]"
              }`}
            >
              {isDanger ? (
                <AlertTriangle className="h-4.5 w-4.5" />
              ) : (
                <HelpCircle className="h-4.5 w-4.5" />
              )}
            </div>
            <div className="min-w-0">
              <h2 id="igt-confirm-title" className="text-sm font-bold text-[var(--ink-primary)]">
                {title}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-secondary)]">
                {message}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label={cancelLabel}
            className="rounded p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {detail && (
          <div className="mt-3 max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-[var(--border-subtle)] bg-[var(--surface-well)] px-3 py-2 font-mono text-[11px] text-[var(--ink-primary)]">
            {detail}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="igt-btn-secondary"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm()}
            className={isDanger ? "igt-btn-danger" : "igt-btn-primary"}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
