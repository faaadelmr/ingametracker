import { useTranslation } from "react-i18next";
import { Cpu, HardDrive, Monitor, RefreshCw } from "lucide-react";
import { HardwareSnapshot, SensorReading } from "../lib/tauri";

interface SystemViewProps {
  hardware: HardwareSnapshot | null;
  liveSensors: SensorReading | null;
  onRefresh: () => void;
}

export default function SystemView({ hardware, liveSensors, onRefresh }: SystemViewProps) {
  const { t } = useTranslation();

  const cpuPct = liveSensors?.cpuUsage != null ? Math.min(100, Math.round(liveSensors.cpuUsage)) : null;
  const gpuPct = liveSensors?.gpuUsage != null ? Math.min(100, Math.round(liveSensors.gpuUsage)) : null;
  const ramPct =
    hardware && liveSensors?.ramUsedMb != null && hardware.live.ramTotalMb > 0
      ? Math.min(100, Math.round((liveSensors.ramUsedMb / hardware.live.ramTotalMb) * 100))
      : null;
  const vramPct =
    hardware && liveSensors?.vramUsedMb != null && hardware.live.primaryGpuVramMb >= 512
      ? Math.min(100, Math.round((liveSensors.vramUsedMb / hardware.live.primaryGpuVramMb) * 100))
      : null;

  return (
    <div className="mx-auto max-w-[1400px] space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold tracking-tight sm:text-2xl">{t("system.title")}</h1>
          <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">{t("system.subtitle")}</p>
        </div>
        <button type="button" onClick={onRefresh} className="igt-btn-secondary">
          <RefreshCw className="h-3.5 w-3.5" />
          {t("system.refresh")}
        </button>
      </div>

      {!hardware ? (
        <div className="igt-panel border-dashed p-10 text-center text-sm text-[var(--ink-muted)]">
          {t("system.previewEmpty")}
        </div>
      ) : (
        <>
          {/* Live Telemetry Matrix — Grouped by Channel (Processor & Memory / Graphics) */}
          <section className="igt-panel space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="igt-label">{t("system.liveSensors")}</h2>
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                {hardware.live.cpuShortName} · {hardware.live.primaryGpuShortName}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              {/* CPU & Memory Channel */}
              <div className="igt-well space-y-3 p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-semibold">
                    <span className="h-2 w-2 rounded-full bg-[var(--signal-cpu)]" />
                    CPU &amp; Memory
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    {hardware.live.cpuShortName}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  <SensorCell
                    label={t("system.cpuUsage")}
                    value={cpuPct != null ? `${cpuPct}%` : "--"}
                    pct={cpuPct}
                    accent="var(--signal-cpu)"
                  />
                  <SensorCell
                    label={t("system.cpuTemp")}
                    value={liveSensors?.cpuTemp != null ? `${Math.round(liveSensors.cpuTemp)}°C` : "--"}
                  />
                  <SensorCell
                    label={t("system.cpuClock")}
                    value={
                      liveSensors?.cpuClockMhz != null
                        ? `${Math.round(liveSensors.cpuClockMhz)} MHz`
                        : "--"
                    }
                  />
                  <SensorCell
                    label={t("system.cpuPower")}
                    value={
                      liveSensors?.cpuPowerW != null && liveSensors.cpuPowerW >= 0.5
                        ? `${Math.round(liveSensors.cpuPowerW)} W`
                        : "--"
                    }
                  />
                  <SensorCell
                    label={t("system.ramUsed")}
                    value={
                      liveSensors?.ramUsedMb != null
                        ? `${(liveSensors.ramUsedMb / 1024).toFixed(1)} GB`
                        : "--"
                    }
                    pct={ramPct}
                    accent="var(--signal-ram)"
                  />
                </div>
              </div>

              {/* GPU & VRAM Channel */}
              <div className="igt-well space-y-3 p-4">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-xs font-semibold">
                    <span className="h-2 w-2 rounded-full bg-[var(--signal-gpu)]" />
                    Graphics &amp; VRAM
                  </span>
                  <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                    {hardware.live.primaryGpuShortName}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                  <SensorCell
                    label={t("system.gpuUsage")}
                    value={gpuPct != null ? `${gpuPct}%` : "--"}
                    pct={gpuPct}
                    accent="var(--signal-gpu)"
                  />
                  <SensorCell
                    label={t("system.gpuTemp")}
                    value={liveSensors?.gpuTemp != null ? `${Math.round(liveSensors.gpuTemp)}°C` : "--"}
                  />
                  <SensorCell
                    label={t("system.gpuClock")}
                    value={
                      liveSensors?.gpuClockMhz != null
                        ? `${Math.round(liveSensors.gpuClockMhz)} MHz`
                        : "--"
                    }
                  />
                  <SensorCell
                    label={t("system.gpuPower")}
                    value={
                      liveSensors?.gpuPowerW != null && liveSensors.gpuPowerW >= 0.5
                        ? `${Math.round(liveSensors.gpuPowerW)} W`
                        : "--"
                    }
                  />
                  <SensorCell
                    label={t("system.vramUsed")}
                    value={
                      liveSensors?.vramUsedMb != null
                        ? hardware.live.primaryGpuVramMb >= 512 &&
                          liveSensors.vramUsedMb <= hardware.live.primaryGpuVramMb * 1.15
                          ? `${Math.round(liveSensors.vramUsedMb)}/${hardware.live.primaryGpuVramMb}`
                          : `${Math.round(liveSensors.vramUsedMb)} MB`
                        : "--"
                    }
                    pct={vramPct}
                    accent="var(--signal-vram)"
                  />
                </div>
              </div>
            </div>
          </section>

          {/* Hardware Spec Sheet */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* CPU */}
            <div className="igt-panel flex flex-col justify-between p-5">
              <div>
                <div className="flex items-center gap-2 igt-label">
                  <Cpu className="h-3.5 w-3.5 text-[var(--signal-cpu)]" />
                  {t("system.cpu")}
                </div>
                <div className="mt-2.5 text-base font-bold tracking-tight">
                  {hardware.live.cpuName}
                </div>
                <div className="mt-1 font-mono text-xs text-[var(--ink-secondary)]">
                  {t("system.coresThreads", {
                    cores: hardware.live.cpuCores,
                    threads: hardware.live.cpuThreads,
                  })}
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-xs">
                <span className="text-[var(--ink-muted)]">{t("system.overlayLabel")}</span>
                <span className="rounded bg-[var(--surface-well)] px-2 py-0.5 font-mono font-semibold text-[var(--accent-ink)]">
                  {hardware.live.cpuShortName}
                </span>
              </div>
            </div>

            {/* RAM + Display + OS */}
            <div className="igt-panel space-y-3 p-5">
              <div className="flex items-center gap-2 igt-label">
                <Monitor className="h-3.5 w-3.5 text-[var(--accent-ink)]" />
                {t("system.display")} · {t("system.ram")} · {t("system.os")}
              </div>
              <div className="divide-y divide-[var(--border-subtle)] text-xs">
                <div className="flex items-center justify-between py-2">
                  <span className="text-[var(--ink-secondary)]">{t("system.ram")}</span>
                  <span className="font-mono font-semibold">
                    {(hardware.live.ramTotalMb / 1024).toFixed(1)} GB
                    {hardware.live.ramType ? ` ${hardware.live.ramType}` : ""}
                    {hardware.live.ramSpeedMhz ? ` @ ${hardware.live.ramSpeedMhz} MHz` : ""}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-[var(--ink-secondary)]">{t("system.display")}</span>
                  <span className="font-mono font-semibold">
                    {hardware.live.resolution} @ {hardware.live.refreshHz} Hz
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-[var(--ink-secondary)]">{t("system.os")}</span>
                  <span className="font-mono font-semibold">{hardware.live.osBuild}</span>
                </div>
              </div>
            </div>
          </div>

          {/* GPUs */}
          <section className="igt-panel overflow-hidden">
            <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5 igt-label">
              <HardDrive className="h-3.5 w-3.5 text-[var(--signal-gpu)]" />
              {t("system.gpu")} ({hardware.live.gpus.length})
            </div>
            <div className="divide-y divide-[var(--border-subtle)]">
              {hardware.live.gpus.map((gpu, idx) => (
                <div
                  key={`${gpu.name}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold">{gpu.name}</span>
                      {gpu.isPrimary && (
                        <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-ink)]">
                          {t("system.primary")}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-4 font-mono text-xs text-[var(--ink-secondary)]">
                      <span>{gpu.vendor}</span>
                      <span>
                        {t("system.vram")}: {gpu.vramMb} MB
                      </span>
                      {gpu.driverVersion && (
                        <span>
                          {t("system.driver")}: {gpu.driverVersion}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="rounded bg-[var(--surface-well)] px-2.5 py-1 text-xs border border-[var(--border-subtle)]">
                    <span className="text-[var(--ink-muted)]">{t("system.overlayLabel")}: </span>
                    <span className="font-mono font-semibold text-[var(--accent-ink)]">
                      {gpu.shortName}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Hardware Profile History */}
          <section className="igt-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
              <div>
                <div className="igt-label">{t("system.profileHistory")}</div>
                <p className="mt-0.5 text-xs text-[var(--ink-secondary)]">
                  {t("system.profileHistoryHint")}
                </p>
              </div>
              <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                #{hardware.live.fingerprint.slice(0, 8)}
              </span>
            </div>
            <div className="divide-y divide-[var(--border-subtle)]">
              {hardware.profiles.map((p, idx) => {
                const prev = hardware.profiles[idx + 1];
                const isActive =
                  p.fingerprint === hardware.live.fingerprint ||
                  p.id === hardware.activeProfile.id;
                const ramGb =
                  p.ramTotalMb != null && p.ramTotalMb > 0
                    ? `${(p.ramTotalMb / 1024).toFixed(p.ramTotalMb % 1024 === 0 ? 0 : 1)} GB`
                    : null;
                const vramLabel =
                  p.gpuVramMb != null && p.gpuVramMb > 0
                    ? `${p.gpuVramMb} MB`
                    : null;

                const cpuChanged = Boolean(
                  prev &&
                    (prev.cpuName !== p.cpuName ||
                      prev.cpuCores !== p.cpuCores ||
                      prev.cpuThreads !== p.cpuThreads),
                );
                const gpuChanged = Boolean(prev && prev.gpuName !== p.gpuName);
                const vramChanged = Boolean(prev && prev.gpuVramMb !== p.gpuVramMb);
                const ramChanged = Boolean(
                  prev &&
                    (prev.ramTotalMb !== p.ramTotalMb ||
                      prev.ramSpeedMhz !== p.ramSpeedMhz),
                );
                const driverChanged = Boolean(prev && prev.gpuDriver !== p.gpuDriver);
                const osChanged = Boolean(prev && prev.osBuild !== p.osBuild);

                const chipCls = (changed: boolean) =>
                  changed
                    ? "rounded border border-amber-500/35 bg-amber-500/12 px-2 py-0.5 font-mono text-[11px] text-[var(--signal-gpu)]"
                    : "rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]";

                return (
                  <div key={p.id} className="space-y-2 px-5 py-3.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 font-medium">
                        <span className={gpuChanged ? "text-[var(--signal-gpu)]" : ""}>
                          {p.gpuName}
                        </span>
                        <span className="text-[var(--ink-muted)]">·</span>
                        <span className={cpuChanged ? "text-[var(--signal-gpu)]" : ""}>
                          {p.cpuName}
                        </span>
                        {isActive && (
                          <span className="rounded border border-[var(--accent-border)] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--accent-ink)]">
                            {t("system.activeProfile")}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 font-mono text-[11px] text-[var(--ink-muted)]">
                        <span>#{p.fingerprint.slice(0, 8)}</span>
                        <span>·</span>
                        <span>
                          {t("system.firstSeen")}: {new Date(p.firstSeen).toLocaleDateString()}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {p.cpuCores != null && p.cpuThreads != null && (
                        <span className={chipCls(cpuChanged)}>
                          {p.cpuCores}C/{p.cpuThreads}T
                        </span>
                      )}
                      {ramGb && (
                        <span className={chipCls(ramChanged)}>
                          RAM {ramGb}
                          {p.ramTotalMb != null ? ` (${p.ramTotalMb} MB)` : ""}
                          {p.ramSpeedMhz ? ` @ ${p.ramSpeedMhz} MHz` : ""}
                        </span>
                      )}
                      {vramLabel && (
                        <span className={chipCls(vramChanged)}>
                          {t("system.vram")} {vramLabel}
                        </span>
                      )}
                      {p.gpuDriver && (
                        <span className={chipCls(driverChanged)}>
                          {t("system.driver")} {p.gpuDriver}
                        </span>
                      )}
                      {p.osBuild && (
                        <span className={chipCls(osChanged)}>{p.osBuild}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}

function SensorCell({
  label,
  value,
  pct,
  accent,
}: {
  label: string;
  value: string;
  pct?: number | null;
  accent?: string;
}) {
  return (
    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 py-2.5">
      <div className="truncate text-[10px] font-medium text-[var(--ink-muted)]">{label}</div>
      <div className="mt-1 truncate font-mono text-sm font-bold">{value}</div>
      {pct != null && accent && (
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
          <div
            style={{ width: `${Math.max(2, pct)}%`, backgroundColor: accent }}
            className="h-full rounded-full transition-[width] duration-300"
          />
        </div>
      )}
    </div>
  );
}
