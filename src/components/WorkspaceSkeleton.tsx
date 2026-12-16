import React from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cloud,
  FolderPlus,
  Hash,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Square,
} from 'lucide-react';
import { getTranslator } from '../i18n/translations';
import type { Language } from '../types/logbook';
import { BrandLogo } from './BrandLogo';

const ROW_WIDTHS = ['w-3/4', 'w-2/3', 'w-4/5', 'w-1/2', 'w-5/6', 'w-3/5', 'w-2/3'];
const TAG_COUNTS = [2, 1, 2, 0, 2, 1, 1];
const CATEGORY_WIDTHS = ['w-24', 'w-20', 'w-28', 'w-16'];
const TAG_ROW_WIDTHS = ['w-16', 'w-20', 'w-14', 'w-24'];
const CHART_BAR_HEIGHTS = [
  'h-8', 'h-12', 'h-6', 'h-16', 'h-24', 'h-14', 'h-20', 'h-10', 'h-28', 'h-18',
  'h-32', 'h-20', 'h-12', 'h-24', 'h-36', 'h-28', 'h-16', 'h-40', 'h-24', 'h-18',
  'h-30', 'h-22', 'h-14', 'h-36', 'h-44', 'h-28', 'h-20', 'h-32', 'h-24', 'h-36',
];

export const SidebarCategoriesSkeleton: React.FC<{ collapsed?: boolean }> = ({ collapsed = false }) => {
  if (collapsed) {
    return (
      <div className="space-y-1 flex flex-col items-center">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="w-9 h-9 rounded-lg flex items-center justify-center">
            <div className="w-3 h-3 rounded-full skeleton-shimmer" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      {CATEGORY_WIDTHS.map((w, i) => (
        <div key={i} className="flex items-center justify-between px-2.5 py-2 rounded-lg">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full skeleton-shimmer shrink-0" />
            <span className={`h-3.5 rounded skeleton-shimmer ${w}`} />
          </div>
          <span className="h-3 w-5 rounded skeleton-shimmer shrink-0" />
        </div>
      ))}
    </div>
  );
};

export const SidebarTagsSkeleton: React.FC<{ collapsed?: boolean }> = ({ collapsed = false }) => {
  if (collapsed) {
    return (
      <div className="space-y-1 flex flex-col items-center">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="w-9 h-9 rounded-lg flex items-center justify-center">
            <div className="w-3.5 h-3.5 rounded skeleton-shimmer" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-0.5">
      {TAG_ROW_WIDTHS.map((w, i) => (
        <div key={i} className="flex items-center justify-between px-2.5 py-2 rounded-lg">
          <div className="flex items-center gap-2 min-w-0">
            <Hash className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)] opacity-45" />
            <span className={`h-3.5 rounded skeleton-shimmer ${w}`} />
          </div>
          <span className="h-3 w-5 rounded skeleton-shimmer shrink-0" />
        </div>
      ))}
    </div>
  );
};

export const LogTableSkeleton: React.FC<{
  lang?: Language;
  rows?: number;
  embedded?: boolean;
}> = ({ lang = 'en', rows = 6, embedded = false }) => {
  const t = getTranslator(lang);

  return (
    <div
      className={
        embedded
          ? 'overflow-hidden'
          : 'rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden'
      }
    >
      {/* Desktop table with real headers + skeleton rows */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full border-collapse text-start">
          <thead>
            <tr className="border-b border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-secondary)]">
              <th className="w-10 py-3 ps-4 pe-2 text-start">
                <span className="text-[var(--text-muted)] flex items-center">
                  <Square className="w-4 h-4" />
                </span>
              </th>
              <th className="w-10 py-3 px-2" aria-label={t('pinned')} />
              <th className="w-36 py-3 px-3 text-start">{t('colCategory')}</th>
              <th className="py-3 px-3 text-start">{t('colMessage')}</th>
              <th className="w-56 py-3 px-3 text-start">{t('colTags')}</th>
              <th className="w-36 py-3 px-3 text-end">{t('colTime')}</th>
              <th className="w-16 py-3 ps-2 pe-4 text-end">{t('colActions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-hairline)]">
            {Array.from({ length: rows }).map((_, idx) => {
              const msgWidth = ROW_WIDTHS[idx % ROW_WIDTHS.length];
              const tagCount = TAG_COUNTS[idx % TAG_COUNTS.length];
              return (
                <tr key={idx}>
                  <td className="py-2.5 ps-4 pe-2 align-middle">
                    <div className="w-4 h-4 rounded skeleton-shimmer" />
                  </td>
                  <td className="py-2.5 px-2 align-middle">
                    <div className="w-5 h-5 rounded skeleton-shimmer" />
                  </td>
                  <td className="py-2.5 px-3 align-middle">
                    <div className="inline-flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full skeleton-shimmer shrink-0" />
                      <span className="h-3.5 w-16 rounded skeleton-shimmer" />
                    </div>
                  </td>
                  <td className="py-2.5 px-3 align-middle">
                    <div className={`h-4 rounded skeleton-shimmer ${msgWidth}`} />
                  </td>
                  <td className="py-2.5 px-3 align-middle">
                    <div className="flex items-center gap-2">
                      {Array.from({ length: tagCount }).map((__, tIdx) => (
                        <div
                          key={tIdx}
                          className={`h-3.5 rounded skeleton-shimmer ${tIdx === 0 ? 'w-14' : 'w-12'}`}
                        />
                      ))}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 align-middle">
                    <div className="flex justify-end">
                      <div className="h-3.5 w-16 rounded skeleton-shimmer" />
                    </div>
                  </td>
                  <td className="py-2.5 ps-2 pe-4 align-middle">
                    <div className="flex justify-end">
                      <div className="w-6 h-6 rounded-md skeleton-shimmer" />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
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

      {/* Static Pagination footer to prevent bottom layout jump */}
      {!embedded && (
        <div className="px-4 py-3 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-secondary)]">
          <div className="flex items-center gap-1.5">
            <span>{t('showing')}</span>
            <span className="inline-block h-3.5 w-4 rounded skeleton-shimmer align-middle" />
            <span>{t('to')}</span>
            <span className="inline-block h-3.5 w-5 rounded skeleton-shimmer align-middle" />
            <span>{t('of')}</span>
            <span className="inline-block h-3.5 w-6 rounded skeleton-shimmer align-middle" />
            <span>{t('logsWord')}</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] opacity-40"
            >
              {lang === 'fa' ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
              <span>{t('prev')}</span>
            </button>

            <div className="hidden sm:flex items-center gap-1">
              <span className="inline-flex items-center justify-center min-w-[28px] h-7 px-2 rounded-md bg-[var(--accent)] text-white font-mono tabular-nums font-medium opacity-80">
                1
              </span>
            </div>

            <button
              type="button"
              disabled
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] opacity-40"
            >
              <span>{t('next')}</span>
              {lang === 'fa' ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="skeleton-page-size">{t('perPage')}</label>
            <select
              id="skeleton-page-size"
              disabled
              value={20}
              onChange={() => {}}
              className="px-2 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] font-mono tabular-nums opacity-80"
            >
              <option value={20}>20</option>
            </select>
          </div>
        </div>
      )}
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
  lang: Language;
  collapsed?: boolean;
  isStatsRoute?: boolean;
}

export const WorkspaceShellSkeleton: React.FC<WorkspaceShellSkeletonProps> = ({
  lang,
  collapsed = false,
  isStatsRoute = false,
}) => {
  const t = getTranslator(lang);

  const CollapseIcon =
    lang === 'fa'
      ? collapsed
        ? PanelRightOpen
        : PanelRightClose
      : collapsed
        ? PanelLeftOpen
        : PanelLeftClose;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t('pleaseWait')}
      className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]"
    >
      {/* Static Desktop Sidebar + Dynamic Category/Tag Skeletons */}
      <aside className="hidden lg:block shrink-0" data-collapsed={collapsed ? 'true' : 'false'}>
        <div
          className={`flex flex-col h-full bg-[var(--bg-surface)] border-e border-[var(--border-hairline)] select-none ${
            collapsed ? 'w-[64px]' : 'w-[256px]'
          }`}
        >
          <div
            className={`px-3 py-3.5 border-b border-[var(--border-hairline)] flex items-center ${
              collapsed ? 'justify-center' : 'justify-between gap-2'
            }`}
          >
            {!collapsed && (
              <div className="flex items-center gap-2.5 min-w-0 ps-1">
                <BrandLogo size={30} />
                <div className="min-w-0">
                  <div className="text-base font-semibold tracking-tight text-[var(--text-primary)] truncate">
                    {t('appName')}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                    <Cloud className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{t('supabasePostgresLabel')}</span>
                  </div>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled
              aria-label={collapsed ? t('expandSidebar') : t('collapseSidebar')}
              className="p-1.5 rounded-lg text-[var(--text-secondary)] opacity-80 shrink-0"
            >
              <CollapseIcon className="w-4 h-4" />
            </button>
          </div>

          <div className={`flex-1 overflow-y-auto py-4 space-y-6 ${collapsed ? 'px-2' : 'px-3'}`}>
            {/* Static navigation items */}
            <div>
              {!collapsed && (
                <div className="px-2 mb-1.5 text-xs font-medium text-[var(--text-muted)]">
                  {t('workspace')}
                </div>
              )}
              <nav className="space-y-1" aria-label={t('workspace')}>
                <div
                  className={`w-full flex items-center ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                  } rounded-lg text-sm ${
                    !isStatsRoute
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <ScrollText className="w-4 h-4 shrink-0" />
                    {!collapsed && <span>{t('allLogs')}</span>}
                  </span>
                </div>

                <div
                  className={`w-full flex items-center ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                  } rounded-lg text-sm text-[var(--text-secondary)]`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Pin className="w-4 h-4 shrink-0 text-[var(--pin-accent)]" />
                    {!collapsed && <span>{t('pinned')}</span>}
                  </span>
                </div>

                <div
                  className={`w-full flex items-center ${
                    collapsed ? 'justify-center px-2 py-2.5' : 'justify-between px-2.5 py-2'
                  } rounded-lg text-sm ${
                    isStatsRoute
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] font-medium'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <BarChart3 className="w-4 h-4 shrink-0" />
                    {!collapsed && <span>{t('statistics')}</span>}
                  </span>
                </div>
              </nav>
            </div>

            {/* Categories (static heading + skeleton rows) */}
            <div>
              <div
                className={`mb-1.5 flex items-center ${
                  collapsed ? 'justify-center' : 'justify-between px-2'
                }`}
              >
                {!collapsed && (
                  <span className="text-xs font-medium text-[var(--text-muted)]">{t('categories')}</span>
                )}
                <span className="p-1.5 rounded text-[var(--text-muted)] opacity-70">
                  <FolderPlus className="w-3.5 h-3.5" />
                </span>
              </div>
              <SidebarCategoriesSkeleton collapsed={collapsed} />
            </div>

            {/* Tags (static heading + skeleton rows) */}
            <div>
              <div
                className={`mb-1.5 flex items-center ${
                  collapsed ? 'justify-center' : 'justify-between px-2'
                }`}
              >
                {!collapsed && (
                  <span className="text-xs font-medium text-[var(--text-muted)]">{t('tags')}</span>
                )}
                <span className="p-1.5 rounded text-[var(--text-muted)] opacity-70">
                  <Plus className="w-3.5 h-3.5" />
                </span>
              </div>
              <SidebarTagsSkeleton collapsed={collapsed} />
            </div>
          </div>
        </div>
      </aside>

      {/* Main Column: Static Header & Filter Bar + Dynamic Logs/Stats Skeleton */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 px-4 sm:px-6 py-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              disabled
              aria-label={t('openNavigation')}
              className="lg:hidden p-2 rounded-lg border border-[var(--border-hairline)] text-[var(--text-secondary)] opacity-80"
            >
              <Menu className="w-4 h-4" />
            </button>
            <BrandLogo size={26} className="lg:hidden" />
            <h1 className="text-base font-semibold tracking-tight text-[var(--text-primary)] truncate">
              {isStatsRoute ? t('statistics') : t('allLogs')}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--accent)] text-white opacity-80 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="sm:hidden">{t('addShort')}</span>
              <span className="hidden sm:inline">{t('addLog')}</span>
            </button>

            <button
              type="button"
              disabled
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] opacity-80 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
              <span className="hidden sm:inline">{t('refreshLogs')}</span>
            </button>

            <div className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-[var(--border-hairline)] bg-[var(--bg-canvas)] whitespace-nowrap shrink-0">
              <span className="h-3.5 w-14 rounded skeleton-shimmer" />
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </div>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto space-y-4">
          {isStatsRoute ? (
            <StatsSkeleton />
          ) : (
            <>
              {/* Static Filter Bar */}
              <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 flex flex-col lg:flex-row lg:items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
                  <input
                    type="search"
                    readOnly
                    disabled
                    value=""
                    placeholder={t('searchPlaceholder')}
                    aria-label={t('searchPlaceholder')}
                    className="w-full ps-9 pe-3 py-2 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] opacity-80"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    disabled
                    aria-label={t('allCategories')}
                    value=""
                    className="px-3 py-2 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] opacity-80"
                  >
                    <option value="">{t('allCategories')}</option>
                  </select>

                  <input
                    type="date"
                    dir="ltr"
                    disabled
                    aria-label="Filter from date"
                    value=""
                    readOnly
                    className="px-3 py-2 text-xs font-mono rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] opacity-80"
                  />

                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] opacity-80 whitespace-nowrap"
                  >
                    <Pin className="w-3.5 h-3.5" />
                    <span>{t('pinned')}</span>
                  </button>
                </div>
              </div>

              <LogTableSkeleton lang={lang} rows={6} />
            </>
          )}
        </main>
      </div>
    </div>
  );
};
