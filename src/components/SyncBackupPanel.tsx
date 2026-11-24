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

interface SyncBackupPanelProps {
  onDataChanged: () => void;
}

export default function SyncBackupPanel({ onDataChanged }: SyncBackupPanelProps) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [restoreCode, setRestoreCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <>
      {/* Cloud Sync */}
      <section className="space-y-4 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="flex items-center gap-2 text-sm font-semibold text-zinc-800 dark:text-zinc-200">
          <Cloud className="h-4 w-4 text-emerald-500" />
          {t("sync.title")}
        </div>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("sync.subtitle")}</p>

        {status?.enabled ? (
          <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {t("sync.yourCode")}
                </div>
                <div className="mt-0.5 font-mono text-xl font-bold tracking-widest text-emerald-600 dark:text-emerald-400">
                  {status.syncCodeDisplay ?? "••••••••"}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800"
              >
                <Copy className="h-3.5 w-3.5" />
                {copied ? t("sync.copied") : t("sync.copy")}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500 dark:text-zinc-400">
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
                onClick={() =>
                  runAction(async () => {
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
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                {t("sync.syncNow")}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  runAction(async () => {
                    await rotateSyncCode();
                    await loadStatus();
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t("sync.rotateCode")}
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(t("sync.deleteConfirm"))) return;
                  runAction(async () => {
                    await deleteCloudData();
                    await loadStatus();
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-500 hover:bg-red-500/10"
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
              onClick={() =>
                runAction(async () => {
                  await enableCloudSync();
                  await loadStatus();
                  onDataChanged();
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Cloud className="h-3.5 w-3.5" />
              {t("sync.enableBtn")}
            </button>

            <div className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <label className="block text-xs font-medium text-zinc-600 dark:text-zinc-400">
                {t("sync.restoreTitle")}
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  type="text"
                  value={restoreCode}
                  onChange={(e) => setRestoreCode(e.target.value.toUpperCase())}
                  placeholder={t("sync.codePlaceholder")}
                  maxLength={9}
                  className="w-40 rounded-lg border border-zinc-300 bg-white px-3 py-1.5 font-mono text-xs tracking-wider uppercase dark:border-zinc-700 dark:bg-zinc-800"
                />
                <button
                  type="button"
                  disabled={busy || restoreCode.replace(/[^A-Z0-9]/g, "").length !== 8}
                  onClick={() =>
                    runAction(async () => {
                      const res = await restoreWithCode(restoreCode);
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
                    })
                  }
                  className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  {t("sync.restoreBtn")}
                </button>
              </div>
            </div>
          </div>
        )}

        {message && <p className="text-xs text-emerald-600 dark:text-emerald-400">{message}</p>}
        {error && <p className="text-xs text-red-500">{error}</p>}
      </section>

      {/* Local Backup */}
      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="text-sm font-semibold text-zinc-800 dark:text-zinc-200">
          {t("sync.backupTitle")}
        </div>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">{t("sync.backupSubtitle")}</p>
        <div className="flex flex-wrap gap-2">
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <Download className="h-3.5 w-3.5" />
            {t("sync.exportBtn")}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runAction(async () => {
                const src = await pickBackupOpenPath();
                if (!src) return;
                const res = await importLocalBackup(src);
                onDataChanged();
                setMessage(
                  t("sync.importSuccess", {
                    games: res.gamesMerged,
                    sessions: res.sessionsMerged,
                    samples: res.samplesMerged,
                  }),
                );
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <Upload className="h-3.5 w-3.5" />
            {t("sync.importBtn")}
          </button>
        </div>
      </section>
    </>
  );
}
