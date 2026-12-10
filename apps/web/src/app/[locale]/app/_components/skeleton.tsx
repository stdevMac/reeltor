export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-[12px] bg-white/[0.04] ${className}`}
    />
  );
}
