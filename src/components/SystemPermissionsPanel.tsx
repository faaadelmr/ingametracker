import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import {
  checkAppUpdate,
  checkPermissions,
  disableCpuTempService,
  enableCpuTempService,
  PendingAppUpdate,
  PermissionStatus,
  setupPermissions,
} from "../lib/tauri";
import ConfirmDialog from "./ConfirmDialog";

export default function SystemPermissionsPanel() {
  const { t } = useTranslation();
  const [perms, setPerms] = useState<PermissionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [cpuMessage, setCpuMessage] = useState<string | null>(null);
  const [cpuError, setCpuError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<PendingAppUpdate | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const pendingUpdateRef = useRef<PendingAppUpdate | null>(null);
  pendingUpdateRef.current = pendingUpdate;

  useEffect(() => {
    return () => {
      void pendingUpdateRef.current?.close();
    };
  }, []);

  const refresh = useCallback(async () => {
    const p = await checkPermissions();
    setPerms(p);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const needsPerfGroup = perms !== null && !perms.inPerfLogUsers && !perms.isElevated;
  const isRunning = Boolean(
    perms && (perms.sensorPipeActive || perms.sensorSidecarActive),
  );
  const isFullyActive = Boolean(
    perms &&
      perms.cpuSensorEnabled &&
      (perms.sensorPipeActive || (perms.isElevated && perms.sensorSidecarActive)),
  );
  const isStarting = Boolean(
    perms && perms.cpuSensorEnabled && perms.sensorTaskInstalled && !perms.sensorPipeActive,
  );
  const isLimitedNonAdmin = Boolean(
    perms &&
      perms.cpuSensorEnabled &&
      !perms.isElevated &&
      !perms.sensorPipeActive &&
      !perms.sensorTaskInstalled &&
      perms.sensorSidecarActive,
  );
  const canUpgradeToService = Boolean(isLimitedNonAdmin && perms?.canInstallSensorService);
  const disableNeedsUac = Boolean(perms?.sensorTaskInstalled && !perms?.isElevated);
  const enableNeedsUac = Boolean(!perms?.isElevated && perms?.canInstallSensorService);

  useEffect(() => {
    if (!isStarting) return;
    let count = 0;
    const timer = setInterval(() => {
      count += 1;
      refresh();
      if (count >= 5) clearInterval(timer);
    }, 1500);
    return () => clearInterval(timer);
  }, [isStarting, refresh]);

  async function handleEnablePerms() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await setupPermissions();
      await refresh();
      setMessage(t("systemPerms.enableDone"));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleEnableCpuSensor() {
    setBusy(true);
    setCpuError(null);
    setCpuMessage(null);
    try {
      const updated = await enableCpuTempService();
      setPerms(updated);
      setCpuMessage(t("systemPerms.cpuServiceEnabled"));
    } catch (err) {
      setCpuError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableCpuSensor() {
    setBusy(true);
    setCpuError(null);
    setCpuMessage(null);
    try {
      const updated = await disableCpuTempService();
      setPerms(updated);
      setCpuMessage(t("systemPerms.cpuServiceDisabled"));
    } catch (err) {
      setCpuError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckUpdate() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await pendingUpdate?.close();
      setPendingUpdate(null);
      const found = await checkAppUpdate();
      if (found) {
        setDownloadPct(null);
        setPendingUpdate(found);
      } else {
        setMessage(t("systemPerms.upToDate"));
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmInstallUpdate() {
    if (!pendingUpdate) return;
    const target = pendingUpdate;
    setInstallingUpdate(true);
    setDownloadPct(0);
    setError(null);
    setMessage(null);
    try {
      await target.install((pct) => setDownloadPct(pct));
      setPendingUpdate(null);
      setMessage(t("systemPerms.updateInstalled", { version: target.version }));
    } catch (err) {
      setPendingUpdate(null);
      await target.close();
      setError(String(err));
    } finally {
      setInstallingUpdate(false);
      setDownloadPct(null);
    }
  }

  async function handleCancelUpdate() {
    if (installingUpdate) return;
    const target = pendingUpdate;
    setPendingUpdate(null);
    if (target) {
      await target.close();
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {/* CPU Temp Sensor Helper */}
      <section className="igt-panel space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              {t("systemPerms.cpuServiceTitle")}
              <span
                className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                  isFullyActive
                    ? "bg-[var(--accent-soft)] text-[var(--accent-ink)]"
                    : isStarting || isLimitedNonAdmin
                      ? "bg-amber-500/15 text-[var(--signal-gpu)]"
                      : "bg-[var(--surface-elevated)] text-[var(--ink-secondary)]"
                }`}
              >
                {isFullyActive
                  ? t("systemPerms.active")
                  : isStarting
                    ? t("systemPerms.starting")
                    : isLimitedNonAdmin
                      ? t("systemPerms.limited")
                      : t("systemPerms.off")}
              </span>
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              {t("systemPerms.cpuServiceSubtitle")}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {canUpgradeToService ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleEnableCpuSensor}
                  className="igt-btn-primary"
                >
                  {t("systemPerms.enableCpuService")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDisableCpuSensor}
                  className="igt-btn-danger"
                >
                  {t("systemPerms.disableCpuSimple")}
                </button>
              </>
            ) : isRunning || perms?.cpuSensorEnabled ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleDisableCpuSensor}
                className="igt-btn-danger"
              >
                {disableNeedsUac
                  ? t("systemPerms.disableCpuService")
                  : t("systemPerms.disableCpuSimple")}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleEnableCpuSensor}
                className="igt-btn-primary"
              >
                {enableNeedsUac
                  ? t("systemPerms.enableCpuService")
                  : t("systemPerms.enableCpuSimple")}
              </button>
            )}
          </div>
        </div>

        {perms && !perms.cpuSensorEnabled && (
          <p className="text-[11px] text-[var(--accent-ink)]">
            {t("systemPerms.cpuServiceOffHint")}
          </p>
        )}

        {perms &&
          perms.cpuSensorEnabled &&
          !perms.isElevated &&
          !perms.sensorTaskInstalled &&
          !perms.canInstallSensorService && (
            <p className="text-[11px] text-[var(--ink-muted)]">
              {t("systemPerms.cpuServicePortableHint")}
            </p>
          )}

        {cpuMessage && <p className="text-xs text-[var(--accent-ink)]">{cpuMessage}</p>}
        {cpuError && <p className="text-xs text-[var(--signal-danger)]">{cpuError}</p>}
      </section>

      {/* App Updates */}
      <section className="igt-panel space-y-3 p-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">{t("systemPerms.title")}</h2>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              {t("systemPerms.subtitle")}
            </p>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleCheckUpdate}
            className="igt-btn-secondary shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            {t("systemPerms.checkUpdate")}
          </button>
        </div>

        {needsPerfGroup && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs">
            <span className="text-[var(--signal-gpu)]">{t("systemPerms.perfMissingHint")}</span>
            <button
              type="button"
              disabled={busy}
              onClick={handleEnablePerms}
              className="igt-btn-primary"
            >
              {t("systemPerms.enableBtn")}
            </button>
          </div>
        )}

        {message && <p className="text-xs text-[var(--accent-ink)]">{message}</p>}
        {error && <p className="text-xs text-[var(--signal-danger)]">{error}</p>}
      </section>

      <ConfirmDialog
        open={pendingUpdate !== null}
        title={t("systemPerms.updateConfirmTitle", {
          version: pendingUpdate?.version ?? "",
        })}
        message={t("systemPerms.updateConfirmBody", {
          current: pendingUpdate?.currentVersion ?? "",
          version: pendingUpdate?.version ?? "",
        })}
        detail={
          pendingUpdate
            ? pendingUpdate.body?.trim()
              ? `v${pendingUpdate.currentVersion} → v${pendingUpdate.version}\n\n${pendingUpdate.body.trim().slice(0, 500)}`
              : `v${pendingUpdate.currentVersion} → v${pendingUpdate.version}`
            : undefined
        }
        confirmLabel={
          installingUpdate
            ? downloadPct !== null
              ? t("systemPerms.updateDownloading", { pct: downloadPct })
              : t("systemPerms.updateInstalling")
            : t("systemPerms.updateInstallBtn")
        }
        cancelLabel={t("library.cancel")}
        tone="primary"
        busy={installingUpdate}
        onConfirm={handleConfirmInstallUpdate}
        onCancel={() => void handleCancelUpdate()}
      />
    </div>
  );
}
