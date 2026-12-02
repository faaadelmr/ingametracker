const SHORTCUT_RE =
  /((?:Ctrl|Alt)\s*\+\s*Shift\s*\+\s*(?:Drag|Scroll|[A-Z])(?=\b|$))/g;

/** Highlights keyboard/mouse shortcuts (e.g. `Ctrl + Shift + F`, `Ctrl + Shift + Drag`) with orange `<kbd>` pills. */
export default function ShortcutText({ text }: { text: string }) {
  const parts = text.split(SHORTCUT_RE);
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <kbd
            key={idx}
            className="mx-0.5 inline-flex items-center whitespace-nowrap rounded border border-orange-500/35 bg-orange-500/12 px-1.5 py-0.5 font-mono text-[10.5px] font-semibold leading-none text-[var(--signal-hot)]"
          >
            {part}
          </kbd>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}
