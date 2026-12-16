import React from 'react';
import { BrandLogo } from './BrandLogo';

const ROW_WIDTHS = ['w-3/4', 'w-2/3', 'w-4/5', 'w-1/2', 'w-5/6', 'w-3/5', 'w-2/3'];
const TAG_COUNTS = [2, 1, 2, 0, 2, 1, 1];
const CHART_BAR_HEIGHTS = [
  'h-8', 'h-12', 'h-6', 'h-16', 'h-24', 'h-14', 'h-20', 'h-10', 'h-28', 'h-18',
  'h-32', 'h-20', 'h-12', 'h-24', 'h-36', 'h-28', 'h-16', 'h-40', 'h-24', 'h-18',
  'h-30', 'h-22', 'h-14', 'h-36', 'h-44', 'h-28', 'h-20', 'h-32', 'h-24', 'h-36',
];

export const LogTableSkeleton: React.FC<{ rows?: number; embedded?: boolean }> = ({
  rows = 7,
  embedded = false,
}) => {
  return (
    <div
      className={
        embedded
          ? 'overflow-hidden'
          : 'rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden'
      }
    >
      {/* Desktop table skeleton */}
      <div className="hidden md:block">
        <div className="border-b border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-3 flex items-center gap-4">
          <div className="w-4 h-4 rounded skeleton-shimmer shrink-0" />
          <div className="w-4 h-4 rounded skeleton-shimmer shrink-0" />
          <div className="w-24 h-3 rounded skeleton-shimmer shrink-0" />
          <div className="flex-1 h-3 rounded skeleton-shimmer max-w-28" />
          <div className="w-36 h-3 rounded skeleton-shimmer shrink-0" />
          <div className="w-24 h-3 rounded skeleton-shimmer shrink-0" />
          <div className="w-10 h-3 rounded skeleton-shimmer shrink-0" />
        </div>
        <div className="divide-y divide-[var(--border-hairline)]">
          {Array.from({ length: rows }).map((_, idx) => {
            const msgWidth = ROW_WIDTHS[idx % ROW_WIDTHS.length];
            const tagCount = TAG_COUNTS[idx % TAG_COUNTS.length];
            return (
              <div key={idx} className="px-4 py-3.5 flex items-center gap-4">
                <div className="w-4 h-4 rounded skeleton-shimmer shrink-0" />
                <div className="w-3.5 h-3.5 rounded-full skeleton-shimmer shrink-0" />
                <div className="w-24 shrink-0">
                  <div className="h-5 w-20 rounded-md skeleton-shimmer" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className={`h-4 rounded skeleton-shimmer ${msgWidth}`} />
                </div>
                <div className="w-44 shrink-0 flex items-center gap-1.5">
                  {Array.from({ length: tagCount }).map((__, tIdx) => (
                    <div
                      key={tIdx}
                      className={`h-5 rounded-md skeleton-shimmer ${tIdx === 0 ? 'w-14' : 'w-12'}`}
                    />
                  ))}
                </div>
                <div className="w-24 shrink-0 flex justify-end">
                  <div className="h-3.5 w-16 rounded skeleton-shimmer" />
                </div>
                <div className="w-8 shrink-0 flex justify-end">
                  <div className="w-6 h-6 rounded-md skeleton-shimmer" />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Mobile card list skeleton */}
      <div className="md:hidden divide-y divide-[var(--border-hairline)]">
        {Array.from({ length: Math.min(rows, 5) }).map((_, idx) => (
          <div key={idx} className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-4 h-4 rounded skeleton-shimmer" />
                <div className="h-5 w-20 rounded-md skeleton-shimmer" />
              </div>
              <div className="h-3.5 w-14 rounded skeleton-shimmer" />
            </div>
            <div className="space-y-1.5">
              <div className={`h-4 rounded skeleton-shimmer ${ROW_WIDTHS[idx % ROW_WIDTHS.length]}`} />
              <div className="h-3.5 w-1/2 rounded skeleton-shimmer" />
            </div>
            <div className="flex items-center gap-1.5">
              <div className="h-5 w-14 rounded-md skeleton-shimmer" />
              <div className="h-5 w-12 rounded-md skeleton-shimmer" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const StatsSkeleton: React.FC = () => {
  return (
    <div className="space-y-6">
      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-3"
          >
            <div className="h-3.5 w-20 rounded skeleton-shimmer" />
            <div className="h-8 w-16 rounded-md skeleton-shimmer" />
            <div className="h-3 w-28 rounded skeleton-shimmer" />
          </div>
        ))}
      </div>

      {/* 30-day activity & Category breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="space-y-1.5">
            <div className="h-4 w-40 rounded skeleton-shimmer" />
            <div className="h-3 w-56 rounded skeleton-shimmer" />
          </div>
          <div className="h-52 flex items-end gap-1 pt-4 border-b border-[var(--border-hairline)]">
            {CHART_BAR_HEIGHTS.map((heightCls, idx) => (
              <div
                key={idx}
                className={`flex-1 rounded-t skeleton-shimmer ${heightCls}`}
              />
            ))}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="space-y-1.5">
            <div className="h-4 w-32 rounded skeleton-shimmer" />
            <div className="h-3 w-44 rounded skeleton-shimmer" />
          </div>
          <div className="space-y-3.5 pt-2">
            {['w-4/5', 'w-3/5', 'w-1/2', 'w-2/5'].map((barW, idx) => (
              <div key={idx} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <div className="h-3.5 w-24 rounded skeleton-shimmer" />
                  <div className="h-3.5 w-8 rounded skeleton-shimmer" />
                </div>
                <div className="h-2 w-full rounded-full bg-[var(--bg-elevated)] overflow-hidden">
                  <div className={`h-full rounded-full skeleton-shimmer ${barW}`} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

interface WorkspaceShellSkeletonProps {
  collapsed?: boolean;
  isStatsRoute?: boolean;
  loadingLabel?: string;
}

export const WorkspaceShellSkeleton: React.FC<WorkspaceShellSkeletonProps> = ({
  collapsed = false,
  isStatsRoute = false,
  loadingLabel = 'Loading workspace',
}) => {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={loadingLabel}
      className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Desktop Sidebar Skeleton */}
      <aside
        className={`hidden lg:flex shrink-0 border-e border-[var(--border-hairline)] bg-[var(--bg-surface)] flex-col ${
          collapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        <div
          className={`px-4 py-4 border-b border-[var(--border-hairline)] flex items-center ${
            collapsed ? 'justify-center' : 'justify-between gap-2'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <BrandLogo size={26} />
            {!collapsed && <div className="h-4 w-20 rounded skeleton-shimmer" />}
          </div>
          {!collapsed && <div className="w-7 h-7 rounded-lg skeleton-shimmer" />}
        </div>

        <div className="p-3 space-y-6 flex-1">
          <div className="space-y-1.5">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className={`h-9 rounded-lg flex items-center ${
                  collapsed ? 'justify-center px-2' : 'gap-2.5 px-3'
                }`}
              >
                <div className="w-4 h-4 rounded skeleton-shimmer shrink-0" />
                {!collapsed && <div className="h-3.5 flex-1 max-w-28 rounded skeleton-shimmer" />}
              </div>
            ))}
          </div>

          {!collapsed && (
            <>
              <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
                <div className="px-3 h-3 w-20 rounded skeleton-shimmer" />
                <div className="space-y-1.5 pt-1">
                  {['w-24', 'w-20', 'w-28', 'w-16'].map((w, i) => (
                    <div key={i} className="px-3 h-8 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <div className="w-2.5 h-2.5 rounded-full skeleton-shimmer" />
                        <div className={`h-3.5 rounded skeleton-shimmer ${w}`} />
                      </div>
                      <div className="h-3 w-5 rounded skeleton-shimmer" />
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
                <div className="px-3 h-3 w-14 rounded skeleton-shimmer" />
                <div className="px-3 pt-1 flex flex-wrap gap-1.5">
                  <div className="h-6 w-14 rounded-md skeleton-shimmer" />
                  <div className="h-6 w-16 rounded-md skeleton-shimmer" />
                  <div className="h-6 w-12 rounded-md skeleton-shimmer" />
                  <div className="h-6 w-16 rounded-md skeleton-shimmer" />
                </div>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main Content Skeleton */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 px-4 sm:px-6 py-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="lg:hidden w-8 h-8 rounded-lg skeleton-shimmer shrink-0" />
            <BrandLogo size={26} className="lg:hidden" />
            <div className="h-5 w-28 sm:w-36 rounded-md skeleton-shimmer" />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="h-8 w-20 sm:w-28 rounded-lg skeleton-shimmer" />
            <div className="h-8 w-9 sm:w-24 rounded-lg skeleton-shimmer" />
            <div className="h-8 w-24 rounded-lg skeleton-shimmer" />
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto space-y-4">
          {isStatsRoute ? (
            <StatsSkeleton />
          ) : (
            <>
              {/* Filter Bar Skeleton */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 flex flex-col lg:flex-row lg:items-center gap-2.5">
                <div className="flex-1 h-9 rounded-lg skeleton-shimmer" />
                <div className="flex flex-wrap items-center gap-2">
                  <div className="h-9 w-32 rounded-lg skeleton-shimmer" />
                  <div className="h-9 w-32 rounded-lg skeleton-shimmer" />
                  <div className="h-9 w-24 rounded-lg skeleton-shimmer" />
                </div>
              </div>

              <LogTableSkeleton rows={7} />
            </>
          )}
        </main>
      </div>
    </div>
  );
};
