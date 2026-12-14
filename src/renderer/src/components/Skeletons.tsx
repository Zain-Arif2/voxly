import type { ReactNode } from "react";

export function SkeletonLine({ className = "" }: { className?: string }) {
  return <span className={`skeleton-line ${className}`} aria-hidden="true" />;
}

export function SkeletonCard({ children }: { children?: ReactNode }) {
  return (
    <div className="skeleton-card" aria-hidden="true">
      {children ?? (
        <>
          <span className="skeleton-line skeleton-line-medium" />
          <span className="skeleton-line skeleton-line-short" />
          <span className="skeleton-line skeleton-line-long" />
        </>
      )}
    </div>
  );
}

export function SkeletonList({ count = 3 }: { count?: number }) {
  return (
    <div className="skeleton-list" role="status" aria-label="Loading">
      {Array.from({ length: count }, (_, index) => (
        <SkeletonCard key={index} />
      ))}
    </div>
  );
}
