import { useEffect, useMemo, useRef, useState } from "react";
import * as echarts from "echarts";
import { useTranslation } from "react-i18next";
import { SampleRecord } from "../lib/tauri";

type ChartMode = "fps" | "usage" | "temp" | "memory";

interface FpsChartProps {
  samples: SampleRecord[];
  isDark: boolean;
}

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function FpsChart({ samples, isDark }: FpsChartProps) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const [mode, setMode] = useState<ChartMode>("fps");

  const labels = useMemo(() => {
    if (samples.length === 0) return [];
    const startMs = new Date(samples[0].ts).getTime();
    return samples.map((s, idx) => {
      const tMs = new Date(s.ts).getTime();
      const elapsed = Number.isFinite(tMs - startMs)
        ? Math.max(0, Math.round((tMs - startMs) / 1000))
        : idx;
      return formatElapsed(elapsed);
    });
  }, [samples]);

  useEffect(() => {
    if (!containerRef.current) return;
    if (!chartRef.current) {
      chartRef.current = echarts.init(containerRef.current);
    }
    const chart = chartRef.current;

    const textColor = isDark ? "#a1a1aa" : "#52525b";
    const splitColor = isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.07)";
    const tooltipBg = isDark ? "#18181b" : "#ffffff";
    const tooltipBorder = isDark ? "#27272a" : "#e4e4e7";

    let series: echarts.SeriesOption[] = [];
    let yAxisName = "";

    if (mode === "fps") {
      yAxisName = "FPS";
      series = [
        {
          name: "FPS",
          type: "line",
          showSymbol: false,
          smooth: 0.15,
          data: samples.map((s) => (s.fps != null ? Number(s.fps.toFixed(1)) : null)),
          lineStyle: { color: "#10b981", width: 2 },
          itemStyle: { color: "#10b981" },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: "rgba(16, 185, 129, 0.42)" },
              { offset: 1, color: "rgba(16, 185, 129, 0.02)" },
            ]),
          },
          markLine: {
            silent: true,
            symbol: "none",
            lineStyle: { color: "#34d399", type: "dashed", opacity: 0.7 },
            data: [{ type: "average", name: "Avg" }],
          },
        },
      ];
    } else if (mode === "usage") {
      yAxisName = "%";
      series = [
        {
          name: "GPU %",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.gpuUsage != null ? Math.round(s.gpuUsage) : null)),
          lineStyle: { color: "#10b981", width: 2 },
          itemStyle: { color: "#10b981" },
        },
        {
          name: "CPU %",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.cpuUsage != null ? Math.round(s.cpuUsage) : null)),
          lineStyle: { color: "#3b82f6", width: 2 },
          itemStyle: { color: "#3b82f6" },
        },
      ];
    } else if (mode === "temp") {
      yAxisName = "°C";
      series = [
        {
          name: "GPU °C",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.gpuTemp != null ? Math.round(s.gpuTemp) : null)),
          lineStyle: { color: "#f59e0b", width: 2 },
          itemStyle: { color: "#f59e0b" },
        },
        {
          name: "CPU °C",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.cpuTemp != null ? Math.round(s.cpuTemp) : null)),
          lineStyle: { color: "#ef4444", width: 2 },
          itemStyle: { color: "#ef4444" },
        },
      ];
    } else {
      yAxisName = "MB";
      series = [
        {
          name: "VRAM (MB)",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.vramUsedMb != null ? Math.round(s.vramUsedMb) : null)),
          lineStyle: { color: "#a855f7", width: 2 },
          itemStyle: { color: "#a855f7" },
        },
        {
          name: "Game RAM (MB)",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.gameRamUsedMb != null ? Math.round(s.gameRamUsedMb) : null)),
          lineStyle: { color: "#06b6d4", width: 2 },
          itemStyle: { color: "#06b6d4" },
        },
        {
          name: "System RAM (MB)",
          type: "line",
          showSymbol: false,
          smooth: 0.2,
          data: samples.map((s) => (s.ramUsedMb != null ? Math.round(s.ramUsedMb) : null)),
          lineStyle: { color: "#64748b", width: 1.5, type: "dashed" },
          itemStyle: { color: "#64748b" },
        },
      ];
    }

    chart.setOption(
      {
        backgroundColor: "transparent",
        tooltip: {
          trigger: "axis",
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          textStyle: { color: isDark ? "#f4f4f5" : "#18181b", fontSize: 12 },
        },
        legend: {
          show: series.length > 1,
          top: 0,
          right: 8,
          textStyle: { color: textColor, fontSize: 11 },
        },
        grid: {
          left: 48,
          right: 18,
          top: 28,
          bottom: 42,
        },
        xAxis: {
          type: "category",
          data: labels,
          boundaryGap: false,
          axisLine: { lineStyle: { color: splitColor } },
          axisLabel: { color: textColor, fontSize: 11 },
        },
        yAxis: {
          type: "value",
          name: yAxisName,
          nameTextStyle: { color: textColor, fontSize: 11 },
          splitLine: { lineStyle: { color: splitColor } },
          axisLabel: { color: textColor, fontSize: 11 },
          max: mode === "usage" ? 100 : undefined,
        },
        dataZoom: [
          { type: "inside", start: 0, end: 100 },
          {
            type: "slider",
            height: 16,
            bottom: 6,
            borderColor: splitColor,
            fillerColor: "rgba(16, 185, 129, 0.18)",
            textStyle: { color: textColor, fontSize: 10 },
          },
        ],
        series,
      },
      true,
    );

    const onResize = () => chart.resize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [samples, labels, mode, isDark]);

  useEffect(() => {
    return () => {
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, []);

  const modes: { id: ChartMode; label: string }[] = [
    { id: "fps", label: t("detail.chartFps") },
    { id: "usage", label: t("detail.chartUsage") },
    { id: "temp", label: t("detail.chartTemp") },
    { id: "memory", label: t("detail.chartMemory") },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
          {t("detail.telemetryChart")}
        </div>
        <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 text-xs dark:border-zinc-800 dark:bg-zinc-900">
          {modes.map((m) => (
            <button
              key={m.id}
              onClick={() => setMode(m.id)}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                mode === m.id
                  ? "bg-emerald-600 text-white"
                  : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div ref={containerRef} className="h-64 w-full" />
    </div>
  );
}
