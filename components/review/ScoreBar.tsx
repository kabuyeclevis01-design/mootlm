"use client";

export function ScoreBar({
  label,
  value,
  compact = false,
}: {
  label: string;
  value: number;
  compact?: boolean;
}) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const hue = 12 + clamped * 1.1; // red → green
  return (
    <div>
      <div
        className={`mb-1 flex justify-between ${compact ? "text-[10px]" : "text-xs"} text-stone-400`}
      >
        <span>{label}</span>
        <span className="tabular-nums">{clamped}</span>
      </div>
      <div className={`${compact ? "h-1" : "h-1.5"} rounded-full bg-stone-800`}>
        <div
          className="h-full rounded-full transition-all duration-700"
          style={{ width: `${clamped}%`, backgroundColor: `hsl(${hue} 70% 50%)` }}
        />
      </div>
    </div>
  );
}
