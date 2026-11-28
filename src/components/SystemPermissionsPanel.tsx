import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Cpu, RefreshCw, ShieldCheck } from "lucide-react";
import {
  checkForAppUpdate,
  checkPermissions,
  disableCpuTempService,
  enableCpuTempService,
  PermissionStatus,
  setupPermissions,
} from "../lib/tauri";

export default function SystemPermissionsPanel() {
  const { t } = useTranslation();
  const [perms, setPerms] = useState<PermissionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [cpuMessage, setCpuMessage] = useState<string | null>(null);
  const [cpuError, setCpuError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const p = await checkPermissions();
    setPerms(p);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const needsPerfGroup = perms !== null && !perms.inPerfLogUsers && !perms.isElevated;
  const isRunning = Boolean(
    perms && (perms.sensorPipeActive || perms.sensorSidecarActive || perms.sensorTaskInstalled),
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
      const res = await checkForAppUpdate();
      if (res.available) {
        setMessage(t("systemPerms.updateInstalled", { version: res.version ?? "" }));
      } else {
        setMessage(t("systemPerms.upToDate"));
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {/* CPU Temp Sensor Helper */}
      <section className="igt-panel space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent-ink)]" />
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
                  <ShieldCheck className="h-3.5 w-3.5" />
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
                <ShieldCheck className="h-3.5 w-3.5" />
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
                <ShieldCheck className="h-3.5 w-3.5" />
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
            <div className="flex items-center gap-2 text-sm font-semibold">
              <RefreshCw className="h-4 w-4 text-[var(--accent-ink)]" />
              {t("systemPerms.title")}
            </div>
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
              <ShieldCheck className="h-3.5 w-3.5" />
              {t("systemPerms.enableBtn")}
            </button>
          </div>
        )}

        {message && <p className="text-xs text-[var(--accent-ink)]">{message}</p>}
        {error && <p className="text-xs text-[var(--signal-danger)]">{error}</p>}
      </section>
    </div>
  );
}
