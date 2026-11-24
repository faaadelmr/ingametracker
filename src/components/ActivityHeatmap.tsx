import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { DailyActivityPoint, formatPlaytime } from "../lib/tauri";

interface ActivityHeatmapProps {
  activity: DailyActivityPoint[];
  isDark: boolean;
}

interface DayCell {
  dateKey: string;
  dateObj: Date;
  playtimeS: number;
  sessionsCount: number;
  inRange: boolean;
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function toDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getLevel(playtimeS: number): 0 | 1 | 2 | 3 | 4 {
  if (playtimeS <= 0) return 0;
  if (playtimeS < 30 * 60) return 1; // < 30m
  if (playtimeS < 90 * 60) return 2; // 30m - 1.5h
  if (playtimeS < 180 * 60) return 3; // 1.5h - 3h
  return 4; // >= 3h
}

const DARK_COLORS = ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"];
const LIGHT_COLORS = ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"];

export default function ActivityHeatmap({ activity, isDark }: ActivityHeatmapProps) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState<DayCell | null>(null);

  const { weeks, monthLabels, totalYearPlaytimeS, activeDays } = useMemo(() => {
    const map = new Map<string, DailyActivityPoint>();
    for (const pt of activity) {
      map.set(pt.date, pt);
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Start 52 weeks ago aligned to Sunday (exact GitHub contribution calendar layout)
    const start = new Date(today);
    start.setDate(today.getDate() - 364);
    const startDow = start.getDay(); // 0 = Sun
    const gridStart = new Date(start);
    gridStart.setDate(start.getDate() - startDow);

    const weekCols: DayCell[][] = [];
    const cursor = new Date(gridStart);
    let totalPt = 0;
    let daysWithPlay = 0;

    while (cursor <= today) {
      const col: DayCell[] = [];
      for (let dow = 0; dow < 7; dow++) {
        const d = new Date(cursor);
        const key = toDateKey(d);
        const inRange = d >= start && d <= today;
        const found = inRange ? map.get(key) : undefined;
        const playtimeS = found?.playtimeS ?? 0;
        const sessionsCount = found?.sessionsCount ?? 0;
        if (inRange && playtimeS > 0) {
          totalPt += playtimeS;
          daysWithPlay += 1;
        }
        col.push({ dateKey: key, dateObj: d, playtimeS, sessionsCount, inRange });
        cursor.setDate(cursor.getDate() + 1);
      }
      weekCols.push(col);
    }

    // Compute month header positions
    const labels: { colIdx: number; label: string }[] = [];
    let prevMonth = -1;
    weekCols.forEach((col, colIdx) => {
      const firstInRange = col.find((c) => c.inRange);
      if (!firstInRange) return;
      const m = firstInRange.dateObj.getMonth();
      if (m !== prevMonth) {
        if (labels.length === 0 || colIdx - labels[labels.length - 1].colIdx >= 3) {
          labels.push({ colIdx, label: MONTH_NAMES[m] });
        }
        prevMonth = m;
      }
    });

    return {
      weeks: weekCols,
      monthLabels: labels,
      totalYearPlaytimeS: totalPt,
      activeDays: daysWithPlay,
    };
  }, [activity]);

  const palette = isDark ? DARK_COLORS : LIGHT_COLORS;

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          {t("dashboard.activityTitle")}
        </div>
        <div className="min-h-[18px] font-mono text-xs text-zinc-600 dark:text-zinc-300">
          {hovered ? (
            <span>
              <span className="font-semibold">
                {hovered.dateObj.toLocaleDateString(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
              </span>
              {" · "}
              {hovered.playtimeS > 0
                ? `${formatPlaytime(hovered.playtimeS)} (${hovered.sessionsCount} ${t("detail.sessionsLabel")})`
                : t("dashboard.noActivityDay")}
            </span>
          ) : (
            <span className="text-zinc-400 dark:text-zinc-500">
              {t("dashboard.activitySummary", {
                days: activeDays,
                time: formatPlaytime(totalYearPlaytimeS),
              })}
            </span>
          )}
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <div className="inline-flex flex-col gap-1.5">
          {/* Month labels */}
          <div className="relative ml-8 h-4 text-[11px] text-zinc-500 dark:text-zinc-400">
            {monthLabels.map((m) => (
              <span
                key={`${m.colIdx}-${m.label}`}
                style={{ left: `${m.colIdx * 15}px` }}
                className="absolute top-0 select-none whitespace-nowrap"
              >
                {m.label}
              </span>
            ))}
          </div>

          {/* Grid: Day labels + 53 week columns */}
          <div className="flex items-start gap-2">
            <div className="grid w-6 grid-rows-7 gap-[3px] text-[10px] leading-[12px] text-zinc-500 dark:text-zinc-400 select-none">
              <span />
              <span>Mon</span>
              <span />
              <span>Wed</span>
              <span />
              <span>Fri</span>
              <span />
            </div>

            <div className="flex gap-[3px]">
              {weeks.map((col, colIdx) => (
                <div key={colIdx} className="grid grid-rows-7 gap-[3px]">
                  {col.map((cell) => {
                    if (!cell.inRange) {
                      return <div key={cell.dateKey} className="h-[12px] w-[12px]" />;
                    }
                    const lvl = getLevel(cell.playtimeS);
                    return (
                      <div
                        key={cell.dateKey}
                        onMouseEnter={() => setHovered(cell)}
                        onMouseLeave={() => setHovered(null)}
                        style={{ backgroundColor: palette[lvl] }}
                        className="h-[12px] w-[12px] rounded-[2px] transition-transform hover:scale-125 hover:ring-1 hover:ring-white/60"
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          {/* Footer legend (GitHub style) */}
          <div className="mt-1 flex items-center justify-between pl-8 text-[11px] text-zinc-500 dark:text-zinc-400">
            <span>{t("dashboard.activityLegendHint")}</span>
            <div className="flex items-center gap-1 select-none">
              <span className="mr-1">{t("dashboard.less")}</span>
              {palette.map((color, i) => (
                <span
                  key={i}
                  style={{ backgroundColor: color }}
                  className="inline-block h-[11px] w-[11px] rounded-[2px]"
                />
              ))}
              <span className="ml-1">{t("dashboard.more")}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
