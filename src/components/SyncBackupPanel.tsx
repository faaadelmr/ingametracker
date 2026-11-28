import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cloud, Copy, Download, KeyRound, RefreshCw, Trash2, Upload } from "lucide-react";
import {
  deleteCloudData,
  enableCloudSync,
  exportLocalBackup,
  formatBytes,
  getSyncStatus,
  importLocalBackup,
  pickBackupOpenPath,
  pickBackupSavePath,
  restoreWithCode,
  rotateSyncCode,
  syncNow,
  SyncStatus,
} from "../lib/tauri";
import ConfirmDialog from "./ConfirmDialog";

interface SyncBackupPanelProps {
  onDataChanged: () => void;
}

type PendingConfirm =
  | { kind: "enable" }
  | { kind: "syncNow" }
  | { kind: "rotateCode" }
  | { kind: "deleteCloud" }
  | { kind: "restore"; code: string }
  | { kind: "importBackup"; path: string };

export default function SyncBackupPanel({ onDataChanged }: SyncBackupPanelProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [restoreCode, setRestoreCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const loadStatus = useCallback(async () => {
    const st = await getSyncStatus();
    setStatus(st);
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy() {
    if (!status?.syncCodeDisplay) return;
    await navigator.clipboard.writeText(status.syncCodeDisplay);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  async function executePending() {
    if (!pending) return;
    const action = pending;
    setPending(null);

    if (action.kind === "enable") {
      await runAction(async () => {
        await enableCloudSync();
        await loadStatus();
        onDataChanged();
      });
    } else if (action.kind === "syncNow") {
      await runAction(async () => {
        const res = await syncNow();
        await loadStatus();
        onDataChanged();
        setMessage(
          t("sync.syncSuccess", {
            upGames: res.uploadedGames,
            upSessions: res.uploadedSessions,
            inGames: res.mergedGames,
            inSessions: res.mergedSessions,
          }),
        );
      });
    } else if (action.kind === "rotateCode") {
      await runAction(async () => {
        await rotateSyncCode();
        await loadStatus();
      });
    } else if (action.kind === "deleteCloud") {
      await runAction(async () => {
        await deleteCloudData();
        await loadStatus();
      });
    } else if (action.kind === "restore") {
      await runAction(async () => {
        const res = await restoreWithCode(action.code);
        setRestoreCode("");
        await loadStatus();
        onDataChanged();
        setMessage(
          t("sync.syncSuccess", {
            upGames: res.uploadedGames,
            upSessions: res.uploadedSessions,
            inGames: res.mergedGames,
            inSessions: res.mergedSessions,
          }),
        );
      });
    } else if (action.kind === "importBackup") {
      await runAction(async () => {
        const res = await importLocalBackup(action.path);
        onDataChanged();
        setMessage(
          t("sync.importSuccess", {
            games: res.gamesMerged,
            sessions: res.sessionsMerged,
            samples: res.samplesMerged,
          }),
        );
      });
    }
  }

  const confirmConfig = (() => {
    if (!pending) return null;
    switch (pending.kind) {
      case "enable":
        return {
          title: t("sync.enableConfirmTitle"),
          message: t("sync.enableConfirm"),
          confirmLabel: t("sync.enableBtn"),
          tone: "primary" as const,
        };
      case "syncNow":
        return {
          title: t("sync.syncNowConfirmTitle"),
          message: t("sync.syncNowConfirm", { count: status?.pendingCount ?? 0 }),
          confirmLabel: t("sync.syncNow"),
          tone: "primary" as const,
        };
      case "rotateCode":
        return {
          title: t("sync.rotateConfirmTitle"),
          message: t("sync.rotateConfirm"),
          detail: status?.syncCodeDisplay ?? undefined,
          confirmLabel: t("sync.rotateCode"),
          tone: "danger" as const,
        };
      case "deleteCloud":
        return {
          title: t("sync.deleteConfirmTitle"),
          message: t("sync.deleteConfirm"),
          detail: status?.syncCodeDisplay ?? undefined,
          confirmLabel: t("sync.deleteCloud"),
          tone: "danger" as const,
        };
      case "restore":
        return {
          title: t("sync.restoreConfirmTitle"),
          message: t("sync.restoreConfirm"),
          detail: pending.code,
          confirmLabel: t("sync.restoreBtn"),
          tone: "primary" as const,
        };
      case "importBackup":
        return {
          title: t("sync.importConfirmTitle"),
          message: t("sync.importConfirm"),
          detail: pending.path.split(/[\\/]/).pop() ?? pending.path,
          confirmLabel: t("sync.importBtn"),
          tone: "primary" as const,
        };
    }
  })();

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {/* Cloud Sync */}
      <section className="igt-panel space-y-4 p-5">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Cloud className="h-4 w-4 text-[var(--accent-ink)]" />
          {t("sync.title")}
        </div>
        <p className="text-xs text-[var(--ink-secondary)]">{t("sync.subtitle")}</p>

        {status?.enabled ? (
          <div className="space-y-3 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] text-[var(--ink-secondary)]">{t("sync.yourCode")}</div>
                <div className="mt-0.5 font-mono text-xl font-bold tracking-widest text-[var(--accent-ink)]">
                  {status.syncCodeDisplay ?? "••••••••"}
                </div>
              </div>
              <button type="button" onClick={handleCopy} className="igt-btn-secondary">
                <Copy className="h-3.5 w-3.5" />
                {copied ? t("sync.copied") : t("sync.copy")}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-[var(--ink-secondary)]">
              <span>
                {t("sync.lastSync")}:{" "}
                {status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString() : t("sync.never")}
              </span>
              <span>{t("sync.pending", { count: status.pendingCount })}</span>
            </div>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPending({ kind: "syncNow" })}
                className="igt-btn-primary"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                {t("sync.syncNow")}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => setPending({ kind: "rotateCode" })}
                className="igt-btn-secondary"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t("sync.rotateCode")}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => setPending({ kind: "deleteCloud" })}
                className="igt-btn-danger"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t("sync.deleteCloud")}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => setPending({ kind: "enable" })}
              className="igt-btn-primary"
            >
              <Cloud className="h-3.5 w-3.5" />
              {t("sync.enableBtn")}
            </button>

            <div className="border-t border-[var(--border-subtle)] pt-3">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                {t("sync.restoreTitle")}
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  type="text"
                  value={restoreCode}
                  onChange={(e) => setRestoreCode(e.target.value.toUpperCase())}
                  placeholder={t("sync.codePlaceholder")}
                  maxLength={9}
                  className="igt-input w-40 px-3 py-1.5 font-mono text-xs uppercase tracking-wider"
                />
                <button
                  type="button"
                  disabled={busy || restoreCode.replace(/[^A-Z0-9]/g, "").length !== 8}
                  onClick={() => setPending({ kind: "restore", code: restoreCode })}
                  className="igt-btn-secondary"
                >
                  {t("sync.restoreBtn")}
                </button>
              </div>
            </div>
          </div>
        )}

        {message && <p className="text-xs text-[var(--accent-ink)]">{message}</p>}
        {error && <p className="text-xs text-[var(--signal-danger)]">{error}</p>}
      </section>

      {/* Local Backup */}
      <section className="igt-panel space-y-3 p-5">
        <div className="text-sm font-semibold">{t("sync.backupTitle")}</div>
        <p className="text-xs text-[var(--ink-secondary)]">{t("sync.backupSubtitle")}</p>
        <div className="flex flex-wrap gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runAction(async () => {
                const dest = await pickBackupSavePath();
                if (!dest) return;
                const size = await exportLocalBackup(dest);
                setMessage(t("sync.exportSuccess", { size: formatBytes(size) }));
              })
            }
            className="igt-btn-secondary"
          >
            <Download className="h-3.5 w-3.5" />
            {t("sync.exportBtn")}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const src = await pickBackupOpenPath();
              if (!src) return;
              setPending({ kind: "importBackup", path: src });
            }}
            className="igt-btn-secondary"
          >
            <Upload className="h-3.5 w-3.5" />
            {t("sync.importBtn")}
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={confirmConfig !== null}
        title={confirmConfig?.title ?? ""}
        message={confirmConfig?.message ?? ""}
        detail={confirmConfig?.detail}
        confirmLabel={confirmConfig?.confirmLabel ?? ""}
        cancelLabel={t("library.cancel")}
        tone={confirmConfig?.tone ?? "primary"}
        busy={busy}
        onConfirm={executePending}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
