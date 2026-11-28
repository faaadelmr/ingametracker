interface GameCoverArtProps {
  name: string;
  coverUrl: string | null;
  source?: string;
  className?: string;
  compact?: boolean;
}

const FALLBACK_PALETTES: [string, string, string][] = [
  ["#13222e", "#0d1620", "#38bdf8"],
  ["#122723", "#0b1817", "#34d399"],
  ["#231c15", "#15120f", "#f59e0b"],
  ["#1e192b", "#13101c", "#a78bfa"],
  ["#162328", "#0e161a", "#22d3ee"],
  ["#26191b", "#171012", "#fb923c"],
];

function hashName(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function getInitials(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "IGT";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

export default function GameCoverArt({
  name,
  coverUrl,
  className = "",
  compact = false,
}: GameCoverArtProps) {
  if (coverUrl) {
    return (
      <img
        src={coverUrl}
        alt={name}
        loading="lazy"
        className={`object-cover bg-[var(--surface-well)] ${className}`}
      />
    );
  }

  const [bgA, bgB, tint] = FALLBACK_PALETTES[hashName(name) % FALLBACK_PALETTES.length];
  const initials = getInitials(name);

  return (
    <div
      style={{
        background: `linear-gradient(135deg, ${bgA} 0%, ${bgB} 100%)`,
      }}
      className={`relative flex items-center justify-center overflow-hidden select-none ${className}`}
    >
      <div
        style={{
          background: `radial-gradient(circle at 80% 15%, ${tint}26 0%, transparent 65%)`,
        }}
        className="pointer-events-none absolute inset-0"
      />
      <span
        style={{ color: tint }}
        className={`relative font-mono font-bold tracking-wider opacity-85 ${
          compact ? "text-xs" : "text-2xl"
        }`}
      >
        {initials}
      </span>
    </div>
  );
}
