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
  const serviceEnabled = Boolean(perms?.sensorTaskInstalled || perms?.sensorPipeActive);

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

  async function handleToggleCpuTempService() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      if (serviceEnabled) {
        const updated = await disableCpuTempService();
        setPerms(updated);
        setMessage(t("systemPerms.cpuServiceDisabled"));
      } else {
        const updated = await enableCpuTempService();
        setPerms(updated);
        setMessage(t("systemPerms.cpuServiceEnabled"));
      }
    } catch (err) {
      setError(String(err));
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
    <div className="space-y-4">
      {/* Opt-in Background CPU Temp Sensor Helper (Program Files + Named Pipe) */}
      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-xl">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-800 dark:text-zinc-200">
              <Cpu className="h-4 w-4 text-emerald-500" />
              {t("systemPerms.cpuServiceTitle")}
              <span
                className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                  perms?.sensorPipeActive || perms?.isElevated
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : serviceEnabled
                      ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                      : "bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"
                }`}
              >
                {perms?.sensorPipeActive || perms?.isElevated
                  ? t("systemPerms.active")
                  : serviceEnabled
                    ? t("systemPerms.starting")
                    : t("systemPerms.off")}
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              {t("systemPerms.cpuServiceSubtitle")}
            </p>
          </div>

          <button
            type="button"
            disabled={busy || (!serviceEnabled && !perms?.canInstallSensorService)}
            onClick={handleToggleCpuTempService}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
              serviceEnabled
                ? "border border-red-500/40 bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:text-red-400"
                : "bg-emerald-600 text-white hover:bg-emerald-500"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {serviceEnabled
              ? t("systemPerms.disableCpuService")
              : t("systemPerms.enableCpuService")}
          </button>
        </div>

        {perms && !serviceEnabled && !perms.canInstallSensorService && (
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {t("systemPerms.cpuServiceRequiresInstall")}
          </p>
        )}
      </section>

      {/* App Updates (+ fallback FPS permission banner only if needed) */}
      <section className="space-y-3 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-800 dark:text-zinc-200">
              <RefreshCw className="h-4 w-4 text-emerald-500" />
              {t("systemPerms.title")}
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              {t("systemPerms.subtitle")}
            </p>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleCheckUpdate}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-semibold hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            {t("systemPerms.checkUpdate")}
          </button>
        </div>

        {needsPerfGroup && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs">
            <span className="text-amber-700 dark:text-amber-300">
              {t("systemPerms.perfMissingHint")}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={handleEnablePerms}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {t("systemPerms.enableBtn")}
            </button>
          </div>
        )}

        {message && <p className="text-xs text-emerald-600 dark:text-emerald-400">{message}</p>}
        {error && <p className="text-xs text-red-500">{error}</p>}
      </section>
    </div>
  );
}
