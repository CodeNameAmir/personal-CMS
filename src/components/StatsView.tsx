import React, { useState } from 'react';
import { getTranslator } from '../i18n/translations';
import type { Language, LogStats } from '../types/logbook';
import { safeHexColor } from '../utils/logFormatters';
import { StatsSkeleton } from './WorkspaceSkeleton';

interface StatsViewProps {
  lang: Language;
  stats: LogStats | null;
  loading: boolean;
  onFilterCategory: (categoryId: string) => void;
  onFilterTag: (tagName: string) => void;
}

export const StatsView: React.FC<StatsViewProps> = ({
  lang,
  stats,
  loading,
  onFilterCategory,
  onFilterTag,
}) => {
  const t = getTranslator(lang);
  const [hoveredDay, setHoveredDay] = useState<{ day: string; count: number } | null>(null);

  if (loading && !stats) {
    return <StatsSkeleton />;
  }

  if (!stats) return null;

  const maxDayCount = Math.max(1, ...stats.by_day.map((d) => d.count));
  const maxTagCount = Math.max(1, ...stats.by_tag.map((tg) => tg.count));

  return (
    <div className="space-y-4">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-[14px]">
        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
          <div className="text-[0.8rem] text-[var(--text-secondary)] mb-2">{t('totalLogs')}</div>
          <div className="text-[1.75rem] font-bold leading-tight tabular-nums text-[var(--text-primary)]">
            {stats.total_logs}
          </div>
          <div className="mt-1.5 text-[0.75rem] text-[var(--text-muted)]">
            {t('recordedEntries')}
          </div>
        </div>

        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
          <div className="text-[0.8rem] text-[var(--text-secondary)] mb-2">{t('pinnedLogs')}</div>
          <div className="text-[1.75rem] font-bold leading-tight tabular-nums text-[var(--pin-accent)]">
            {stats.pinned_logs}
          </div>
          <div className="mt-1.5 text-[0.75rem] text-[var(--text-muted)]">{t('keptAtTop')}</div>
        </div>

        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
          <div className="text-[0.8rem] text-[var(--text-secondary)] mb-2">{t('categories')}</div>
          <div className="text-[1.75rem] font-bold leading-tight tabular-nums text-[var(--text-primary)]">
            {stats.total_categories}
          </div>
          <div className="mt-1.5 text-[0.75rem] text-[var(--text-muted)]">{t('activeWorkspaces')}</div>
        </div>

        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
          <div className="text-[0.8rem] text-[var(--text-secondary)] mb-2">{t('activeTags')}</div>
          <div className="text-[1.75rem] font-bold leading-tight tabular-nums text-[var(--text-primary)]">
            {stats.total_tags}
          </div>
          <div className="mt-1.5 text-[0.75rem] text-[var(--text-muted)]">{t('uniqueLabels')}</div>
        </div>
      </div>

      {/* 1.5fr / 1fr Charts Grid matching reference HTML */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-[14px]">
        {/* 30-day activity bar chart */}
        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
          <div className="flex items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[0.92rem] font-semibold text-[var(--text-primary)] mb-1">
                {t('activity30Days')}
              </h2>
              <p className="text-[0.78rem] text-[var(--text-muted)]">{t('dailyVolume')}</p>
            </div>
            {hoveredDay && (
              <div className="text-xs font-mono tabular-nums text-[var(--text-primary)] shrink-0">
                {hoveredDay.day}: <span className="font-semibold">{hoveredDay.count}</span>
              </div>
            )}
          </div>

          <div className="relative h-[220px] flex flex-col">
            <div className="relative flex-1 flex items-end gap-1 pt-2 border-b border-[var(--chart-grid)]" dir="ltr">
              {/* Subtle horizontal gridlines matching Chart.js look */}
              <div className="pointer-events-none absolute inset-0 flex flex-col justify-between">
                <div className="border-t border-[var(--chart-grid)]" />
                <div className="border-t border-[var(--chart-grid)]" />
                <div className="border-t border-[var(--chart-grid)]" />
                <div className="border-t border-[var(--chart-grid)]" />
              </div>

              {stats.by_day.map((d) => {
                const heightPct = d.count === 0 ? 0 : Math.max(6, Math.round((d.count / maxDayCount) * 100));
                const isHovered = hoveredDay?.day === d.day;
                return (
                  <button
                    key={d.day}
                    type="button"
                    onMouseEnter={() => setHoveredDay(d)}
                    onMouseLeave={() => setHoveredDay(null)}
                    onFocus={() => setHoveredDay(d)}
                    aria-label={`${d.day}: ${d.count} logs`}
                    className="relative z-10 flex-1 h-full flex items-end group focus:outline-none"
                  >
                    <span
                      className={`w-full rounded-t-[4px] transition-opacity ${
                        d.count === 0
                          ? 'bg-transparent'
                          : isHovered
                            ? 'bg-[var(--accent)] opacity-100'
                            : 'bg-[var(--accent)] opacity-85 group-hover:opacity-100'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </button>
                );
              })}
            </div>
            <div
              dir="ltr"
              className="mt-2 flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--chart-tick)]"
            >
              <span>{stats.by_day[0]?.day || ''}</span>
              <span>{stats.by_day[Math.floor(stats.by_day.length / 2)]?.day || ''}</span>
              <span>{stats.by_day[stats.by_day.length - 1]?.day || ''}</span>
            </div>
          </div>
        </div>

        {/* Category breakdown */}
        <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
          <div className="mb-4">
            <h2 className="text-[0.92rem] font-semibold text-[var(--text-primary)] mb-1">
              {t('logsByCategory')}
            </h2>
            <p className="text-[0.78rem] text-[var(--text-muted)]">{t('clickCatFilter')}</p>
          </div>
          {stats.by_category.length === 0 ? (
            <div className="py-12 text-center text-[0.84rem] text-[var(--text-muted)]">
              {t('noCategorizedLogs')}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {stats.by_category.map((cat) => {
                const sharePct =
                  stats.total_logs > 0 ? Math.round((cat.count / stats.total_logs) * 100) : 0;
                const safeColor = safeHexColor(cat.category_color);
                return (
                  <button
                    key={cat.category_id}
                    type="button"
                    onClick={() => onFilterCategory(cat.category_id)}
                    className="w-full text-start group"
                  >
                    <div className="flex items-center justify-between text-[0.82rem] mb-[5px]">
                      <span className="inline-flex items-center gap-[7px] font-medium text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: safeColor }}
                        />
                        <span className="truncate">{cat.category_name}</span>
                      </span>
                      <span className="tabular-nums text-[var(--text-primary)] shrink-0">
                        {cat.count}{' '}
                        <span className="text-[var(--text-muted)]">({sharePct}%)</span>
                      </span>
                    </div>
                    <div className="h-[6px] w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${sharePct}%`, backgroundColor: safeColor }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Tag distribution grid matching reference HTML */}
      <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-[18px]">
        <div className="mb-4">
          <h2 className="text-[0.92rem] font-semibold text-[var(--text-primary)] mb-1">
            {t('tagDistribution')}
          </h2>
          <p className="text-[0.78rem] text-[var(--text-muted)]">{t('mostUsedTags')}</p>
        </div>
        {stats.by_tag.length === 0 ? (
          <div className="py-8 text-center text-[0.84rem] text-[var(--text-muted)]">
            {t('noTagsAssigned')}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-[14px]">
            {stats.by_tag.slice(0, 12).map((tag) => {
              const widthPct = Math.round((tag.count / maxTagCount) * 100);
              const safeColor = safeHexColor(tag.tag_color);
              return (
                <button
                  key={tag.tag_id}
                  type="button"
                  onClick={() => onFilterTag(tag.tag_name)}
                  className="text-start group"
                >
                  <div className="flex items-center justify-between text-[0.82rem] mb-[5px]">
                    <span
                      dir="ltr"
                      className="font-mono truncate group-hover:underline"
                      style={{ color: safeColor }}
                    >
                      #{tag.tag_name}
                    </span>
                    <span className="tabular-nums text-[var(--text-primary)] shrink-0">
                      {tag.count}
                    </span>
                  </div>
                  <div className="h-[6px] w-full rounded-full bg-[var(--bg-canvas)] overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${widthPct}%`, backgroundColor: safeColor }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
