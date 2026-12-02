import { Fragment, ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw } from "lucide-react";
import {
  disableCpuTempService,
  enableCpuTempService,
  LatestReleaseInfo,
  PendingAppUpdate,
  PermissionStatus,
  setupPermissions,
} from "../lib/tauri";

export interface SystemPermissionsPanelProps {
  perms: PermissionStatus | null;
  onPermsChange: (next: PermissionStatus) => void;
  onRefreshPerms: () => Promise<void>;
  currentVersion?: string;
  pendingUpdate: PendingAppUpdate | null;
  releaseInfo: LatestReleaseInfo | null;
  checkingUpdate: boolean;
  installingUpdate: boolean;
  downloadPct: number | null;
  updateMessage: string | null;
  updateError: string | null;
  onCheckUpdate: () => void | Promise<void>;
  onInstallUpdate: () => void | Promise<void>;
}

export default function SystemPermissionsPanel({
  perms,
  onPermsChange,
  onRefreshPerms,
  currentVersion,
  pendingUpdate,
  releaseInfo,
  checkingUpdate,
  installingUpdate,
  downloadPct,
  updateMessage,
  updateError,
  onCheckUpdate,
  onInstallUpdate,
}: SystemPermissionsPanelProps) {
  const { t } = useTranslation();
  const [cpuBusy, setCpuBusy] = useState(false);
  const [permsBusy, setPermsBusy] = useState(false);
  const [cpuMessage, setCpuMessage] = useState<string | null>(null);
  const [cpuError, setCpuError] = useState<string | null>(null);
  const [permsMessage, setPermsMessage] = useState<string | null>(null);
  const [permsError, setPermsError] = useState<string | null>(null);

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
    perms &&
      perms.cpuSensorEnabled &&
      perms.sensorTaskInstalled &&
      !perms.sensorPipeActive &&
      !perms.isElevated,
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
      void onRefreshPerms();
      if (count >= 5) clearInterval(timer);
    }, 1500);
    return () => clearInterval(timer);
  }, [isStarting, onRefreshPerms]);

  async function handleEnablePerms() {
    setPermsBusy(true);
    setPermsError(null);
    setPermsMessage(null);
    try {
      await setupPermissions();
      await onRefreshPerms();
      setPermsMessage(t("systemPerms.enableDone"));
    } catch (err) {
      setPermsError(String(err));
    } finally {
      setPermsBusy(false);
    }
  }

  async function handleEnableCpuSensor() {
    setCpuBusy(true);
    setCpuError(null);
    setCpuMessage(null);
    try {
      const updated = await enableCpuTempService();
      onPermsChange(updated);
      setCpuMessage(t("systemPerms.cpuServiceEnabled"));
    } catch (err) {
      setCpuError(String(err));
    } finally {
      setCpuBusy(false);
    }
  }

  async function handleDisableCpuSensor() {
    setCpuBusy(true);
    setCpuError(null);
    setCpuMessage(null);
    try {
      const updated = await disableCpuTempService();
      onPermsChange(updated);
      setCpuMessage(t("systemPerms.cpuServiceDisabled"));
    } catch (err) {
      setCpuError(String(err));
    } finally {
      setCpuBusy(false);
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
                  disabled={cpuBusy}
                  onClick={handleEnableCpuSensor}
                  className="igt-btn-primary"
                >
                  {t("systemPerms.enableCpuService")}
                </button>
                <button
                  type="button"
                  disabled={cpuBusy}
                  onClick={handleDisableCpuSensor}
                  className="igt-btn-danger"
                >
                  {t("systemPerms.disableCpuSimple")}
                </button>
              </>
            ) : isRunning || perms?.cpuSensorEnabled ? (
              <button
                type="button"
                disabled={cpuBusy}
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
                disabled={cpuBusy}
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
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">{t("systemPerms.title")}</h2>
              {currentVersion && (
                <span className="rounded bg-[var(--surface-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--ink-secondary)]">
                  {t("systemPerms.installedVersion", { version: currentVersion })}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[var(--ink-secondary)]">
              {t("systemPerms.subtitle")}
            </p>
          </div>

          <button
            type="button"
            disabled={checkingUpdate || installingUpdate}
            onClick={() => void onCheckUpdate()}
            className="igt-btn-secondary shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
            {t("systemPerms.checkUpdate")}
          </button>
        </div>

        {pendingUpdate && (
          <div className="space-y-2.5 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-[var(--accent-ink)]">
                  {t("systemPerms.updateAvailableTitle")}
                </p>
                <p className="mt-0.5 text-xs text-[var(--ink-primary)]">
                  {t("systemPerms.updateAvailableBody", {
                    current: pendingUpdate.currentVersion,
                    version: pendingUpdate.version,
                  })}
                </p>
              </div>
              <button
                type="button"
                disabled={installingUpdate}
                onClick={() => void onInstallUpdate()}
                className="igt-btn-primary shrink-0"
              >
                {installingUpdate
                  ? downloadPct !== null
                    ? t("systemPerms.updateDownloading", { pct: downloadPct })
                    : t("systemPerms.updateInstalling")
                  : t("systemPerms.updateNowBtn", { version: pendingUpdate.version })}
              </button>
            </div>
            {installingUpdate && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
                <div
                  className={`h-full rounded-full bg-[var(--accent)] transition-all duration-200 ${
                    downloadPct === null ? "w-full animate-pulse" : ""
                  }`}
                  style={downloadPct !== null ? { width: `${downloadPct}%` } : undefined}
                />
              </div>
            )}
            {(() => {
              const releaseMatchesPending =
                releaseInfo?.tagName.replace(/^v/i, "") === pendingUpdate.version.replace(/^v/i, "");
              const notesText = (
                (releaseMatchesPending ? releaseInfo?.body?.trim() : "") ||
                pendingUpdate.body?.trim() ||
                releaseInfo?.body?.trim()
              )?.trim();
              if (!notesText) return null;
              return (
                <div className="max-h-52 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--surface-well)] px-3 py-2 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                  <ReleaseNotesBody text={notesText} />
                </div>
              );
            })()}
          </div>
        )}

        {!pendingUpdate && releaseInfo && (
          <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-[var(--ink-muted)]">
                  {t("systemPerms.latestReleaseLabel")}:
                </span>
                <span className="rounded bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-ink)]">
                  {releaseInfo.tagName}
                </span>
              </div>
              {releaseInfo.publishedAt && (
                <span className="text-[11px] text-[var(--ink-muted)]">
                  {new Date(releaseInfo.publishedAt).toLocaleDateString()}
                </span>
              )}
            </div>
            {releaseInfo.body.trim() && (
              <div className="max-h-52 overflow-y-auto rounded border border-[var(--border-subtle)] bg-[var(--surface-base)] px-3 py-2 text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                <ReleaseNotesBody text={releaseInfo.body.trim()} />
              </div>
            )}
          </div>
        )}

        {updateMessage && <p className="text-xs text-[var(--accent-ink)]">{updateMessage}</p>}
        {updateError && <p className="text-xs text-[var(--signal-danger)]">{updateError}</p>}

        {needsPerfGroup && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs">
            <span className="text-[var(--signal-gpu)]">{t("systemPerms.perfMissingHint")}</span>
            <button
              type="button"
              disabled={permsBusy}
              onClick={handleEnablePerms}
              className="igt-btn-primary"
            >
              {t("systemPerms.enableBtn")}
            </button>
          </div>
        )}

        {permsMessage && <p className="text-xs text-[var(--accent-ink)]">{permsMessage}</p>}
        {permsError && <p className="text-xs text-[var(--signal-danger)]">{permsError}</p>}
      </section>
    </div>
  );
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = text.split(
    /(\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*]+\*|`[^`]+`)/g,
  );
  return tokens.map((tok, i) => {
    const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(tok);
    if (linkMatch) {
      return (
        <a
          key={i}
          href={linkMatch[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--accent-ink)] underline underline-offset-2 hover:opacity-80"
        >
          {linkMatch[1]}
        </a>
      );
    }
    if (
      ((tok.startsWith("**") && tok.endsWith("**")) ||
        (tok.startsWith("__") && tok.endsWith("__"))) &&
      tok.length > 4
    ) {
      return (
        <strong key={i} className="font-semibold text-[var(--ink-primary)]">
          {tok.slice(2, -2)}
        </strong>
      );
    }
    if (tok.startsWith("~~") && tok.endsWith("~~") && tok.length > 4) {
      return (
        <del key={i} className="line-through opacity-75">
          {tok.slice(2, -2)}
        </del>
      );
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return (
        <em key={i} className="italic">
          {tok.slice(1, -1)}
        </em>
      );
    }
    if (tok.startsWith("`") && tok.endsWith("`") && tok.length > 2) {
      return (
        <code
          key={i}
          className="rounded bg-[var(--surface-elevated)] px-1 py-0.5 font-mono text-[10px] text-[var(--ink-primary)]"
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  return splitTableRow(trimmed).every((cell) => /^:?-{3,}:?$/.test(cell));
}

function ReleaseNotesBody({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trimEnd();

    if (!line.trim()) {
      blocks.push(<div key={i} className="h-1" />);
      i += 1;
      continue;
    }

    // Fenced code block
    if (/^\s*```/.test(line)) {
      const startIdx = i;
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre
          key={startIdx}
          className="overflow-x-auto rounded border border-[var(--border-subtle)] bg-[var(--surface-well)] px-2.5 py-2 font-mono text-[10px] leading-relaxed text-[var(--ink-primary)]"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={i} className="my-1.5 border-[var(--border-subtle)]" />);
      i += 1;
      continue;
    }

    // Markdown table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const startIdx = i;
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={startIdx} className="overflow-x-auto rounded border border-[var(--border-subtle)]">
          <table className="w-full border-collapse text-left text-[10px]">
            <thead className="bg-[var(--surface-elevated)] text-[var(--ink-primary)]">
              <tr>
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="border-b border-[var(--border-subtle)] px-2 py-1 font-semibold"
                  >
                    {renderInlineMarkdown(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="border-b border-[var(--border-subtle)] last:border-b-0">
                  {headers.map((_, ci) => (
                    <td key={ci} className="px-2 py-1">
                      {renderInlineMarkdown(row[ci] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote (group consecutive lines)
    if (/^\s*>\s?/.test(line)) {
      const startIdx = i;
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={startIdx}
          className="space-y-0.5 border-l-2 border-[var(--accent-border)] pl-2.5 italic text-[var(--ink-muted)]"
        >
          {quoteLines.map((q, qi) => (
            <p key={qi}>{renderInlineMarkdown(q)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Headings (# to ######)
    const hMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      blocks.push(
        <p
          key={i}
          className={`font-semibold text-[var(--ink-primary)] ${
            level <= 2 ? "pt-0.5 text-xs" : "text-[11px]"
          }`}
        >
          {renderInlineMarkdown(hMatch[2])}
        </p>,
      );
      i += 1;
      continue;
    }

    // Task list or unordered list (supports nested indentation)
    const ulMatch = /^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (ulMatch) {
      const indent = Math.min(3, Math.floor(ulMatch[1].length / 2));
      const checked = ulMatch[2];
      blocks.push(
        <div key={i} className="flex gap-1.5" style={{ paddingLeft: `${indent * 12 + 4}px` }}>
          <span className="shrink-0 text-[var(--ink-muted)]">
            {checked !== undefined ? (checked.toLowerCase() === "x" ? "☑" : "☐") : "•"}
          </span>
          <span className="min-w-0 flex-1">{renderInlineMarkdown(ulMatch[3])}</span>
        </div>,
      );
      i += 1;
      continue;
    }

    // Ordered list
    const olMatch = /^(\s*)(\d+)\.\s+(.+)$/.exec(line);
    if (olMatch) {
      const indent = Math.min(3, Math.floor(olMatch[1].length / 2));
      blocks.push(
        <div key={i} className="flex gap-1.5" style={{ paddingLeft: `${indent * 12 + 4}px` }}>
          <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)]">
            {olMatch[2]}.
          </span>
          <span className="min-w-0 flex-1">{renderInlineMarkdown(olMatch[3])}</span>
        </div>,
      );
      i += 1;
      continue;
    }

    blocks.push(<p key={i}>{renderInlineMarkdown(line)}</p>);
    i += 1;
  }

  return <div className="space-y-1">{blocks}</div>;
}
