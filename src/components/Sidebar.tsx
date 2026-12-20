import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Cloud,
  FileText,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  X,
} from 'lucide-react';
import { getTranslator } from '../i18n/translations';
import type { Category, CloudProviderId, Language, LogFilters, Tag } from '../types/logbook';
import { DEFAULT_CLOUD_PROVIDER, getProviderStorageLabelKey } from '../utils/cloudProvider';
import { safeHexColor } from '../utils/logFormatters';
import { BrandLogo } from './BrandLogo';
import { SidebarCategoriesSkeleton, SidebarTagsSkeleton } from './WorkspaceSkeleton';

interface SidebarProps {
  lang: Language;
  activeTab: 'logs' | 'stats';
  onSelectTab: (tab: 'logs' | 'stats') => void;
  categories: Category[];
  tags: Tag[];
  filters: LogFilters;
  totalLogsCount: number;
  pinnedCount: number;
  onFilterChange: (patch: Partial<LogFilters>) => void;
  onToggleTagFilter: (tagName: string) => void;
  onOpenNewCategory: () => void;
  onEditCategory: (cat: Category) => void;
  onOpenNewTag: () => void;
  onEditTag: (tag: Tag) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  loading?: boolean;
  provider?: CloudProviderId;
}

export const Sidebar: React.FC<SidebarProps> = ({
  lang,
  activeTab,
  onSelectTab,
  categories,
  tags,
  filters,
  totalLogsCount,
  pinnedCount,
  onFilterChange,
  onToggleTagFilter,
  onOpenNewCategory,
  onEditCategory,
  onOpenNewTag,
  onEditTag,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  loading = false,
  provider = DEFAULT_CLOUD_PROVIDER,
}) => {
  const t = getTranslator(lang);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const isAllView =
    activeTab === 'logs' &&
    !filters.pinnedOnly &&
    !filters.categoryId &&
    filters.selectedTags.length === 0;

  const renderSidebarBody = (isCollapsed: boolean, isMobileDrawer: boolean) => (
    <div
      className={`flex flex-col h-full bg-[var(--bg-sidebar)] border-e border-[var(--border-hairline)] select-none transition-[width] duration-200 ${
        isCollapsed ? 'w-[68px]' : 'w-[256px]'
      }`}
    >
      {/* Brand + Collapse Toggle (exact 64px height matching topbar) */}
      <div
        className={`px-4 h-[64px] shrink-0 border-b border-[var(--border-hairline)] flex items-center ${
          isCollapsed ? 'justify-center' : 'justify-between gap-2'
        }`}
      >
        {!isCollapsed && (
          <div className="flex items-center gap-[10px] min-w-0">
            <BrandLogo size={30} />
            <div className="min-w-0">
              <div className="text-[1rem] font-bold tracking-[-0.015em] leading-tight text-[var(--text-primary)] truncate">
                {t('appName')}
              </div>
              <div className="mt-[2px] flex items-center gap-[5px] text-[0.72rem] leading-tight text-[var(--text-muted)]">
                <span
                  className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                    isOnline ? 'bg-[#10b981]' : 'bg-[#ef4444]'
                  }`}
                  aria-hidden="true"
                />
                <Cloud className="w-[11px] h-[11px] shrink-0" />
                <span className="truncate">{t(getProviderStorageLabelKey(provider))}</span>
              </div>
            </div>
          </div>
        )}

        {isMobileDrawer ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label={t('closeNavigation')}
            className="w-[30px] h-[30px] rounded-[7px] border border-transparent inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-hairline)]"
          >
            <X className="w-4 h-4" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={isCollapsed ? t('expandSidebar') : t('collapseSidebar')}
            aria-expanded={!isCollapsed}
            title={isCollapsed ? t('expandSidebar') : t('collapseSidebar')}
            className="w-[30px] h-[30px] rounded-[7px] border border-transparent inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-hairline)] shrink-0"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto py-[14px] px-[10px]">
        {/* Workspace primary views */}
        <div className="mb-[20px]">
          {!isCollapsed && (
            <div className="px-2 pb-1.5 text-[0.72rem] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
              {t('workspace')}
            </div>
          )}
          <nav className="space-y-0.5" aria-label={t('workspace')}>
            <button
              type="button"
              onClick={() => {
                onSelectTab('logs');
                onFilterChange({
                  categoryId: '',
                  selectedTags: [],
                  pinnedOnly: false,
                });
                onCloseMobile();
              }}
              aria-label={t('allLogs')}
              title={isCollapsed ? `${t('allLogs')} (${totalLogsCount})` : undefined}
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-[10px] py-[8px]'
              } rounded-[8px] text-[0.84rem] font-medium transition-colors ${
                isAllView
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-[9px] min-w-0">
                <FileText className="w-[15px] h-[15px] shrink-0" />
                {!isCollapsed && <span className="truncate">{t('allLogs')}</span>}
              </span>
              {!isCollapsed && (
                <span className="text-[0.75rem] tabular-nums text-[var(--text-muted)] shrink-0">
                  {totalLogsCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onSelectTab('logs');
                onFilterChange({ pinnedOnly: !filters.pinnedOnly });
                onCloseMobile();
              }}
              aria-label={t('pinned')}
              title={isCollapsed ? `${t('pinned')} (${pinnedCount})` : undefined}
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-[10px] py-[8px]'
              } rounded-[8px] text-[0.84rem] font-medium transition-colors ${
                activeTab === 'logs' && filters.pinnedOnly
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-[9px] min-w-0">
                <Pin className="w-[15px] h-[15px] shrink-0 text-[#f59e0b]" />
                {!isCollapsed && <span className="truncate">{t('pinned')}</span>}
              </span>
              {!isCollapsed && (
                <span className="text-[0.75rem] tabular-nums text-[var(--text-muted)] shrink-0">
                  {pinnedCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onSelectTab('stats');
                onCloseMobile();
              }}
              aria-label={t('statistics')}
              title={isCollapsed ? t('statistics') : undefined}
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-[10px] py-[8px]'
              } rounded-[8px] text-[0.84rem] font-medium transition-colors ${
                activeTab === 'stats'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-[9px] min-w-0">
                <BarChart3 className="w-[15px] h-[15px] shrink-0" />
                {!isCollapsed && <span className="truncate">{t('statistics')}</span>}
              </span>
            </button>
          </nav>
        </div>

        {/* Categories */}
        <div className="mb-[20px]">
          <div
            className={`px-2 pb-1.5 flex items-center ${
              isCollapsed ? 'justify-center' : 'justify-between'
            }`}
          >
            {!isCollapsed && (
              <span className="text-[0.72rem] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                {t('categories')}
              </span>
            )}
            <button
              type="button"
              onClick={onOpenNewCategory}
              aria-label={t('addCategory')}
              title={t('addCategory')}
              className="w-[22px] h-[22px] rounded-[6px] inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <Plus className="w-[13px] h-[13px]" />
            </button>
          </div>

          {loading && categories.length === 0 ? (
            <SidebarCategoriesSkeleton collapsed={isCollapsed} />
          ) : isCollapsed ? (
            <div className="space-y-0.5 flex flex-col items-center">
              {categories.map((cat) => {
                const active = activeTab === 'logs' && filters.categoryId === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      onSelectTab('logs');
                      onFilterChange({ categoryId: active ? '' : cat.id });
                    }}
                    aria-label={`${cat.name} (${cat.log_count ?? 0})`}
                    title={`${cat.name} (${cat.log_count ?? 0})`}
                    className={`w-9 h-9 rounded-[8px] flex items-center justify-center transition-colors ${
                      active
                        ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--border-strong)]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: safeHexColor(cat.color) }}
                    />
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-0.5">
              {categories.length === 0 ? (
                <div className="px-[10px] py-[6px] text-[0.78rem] text-[var(--text-muted)]">
                  {t('noCategoriesYet')}
                </div>
              ) : (
                categories.map((cat) => {
                  const active = activeTab === 'logs' && filters.categoryId === cat.id;
                  return (
                    <div
                      key={cat.id}
                      className={`group flex items-center justify-between gap-2 px-[10px] py-[8px] rounded-[8px] text-[0.84rem] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectTab('logs');
                          onFilterChange({ categoryId: active ? '' : cat.id });
                          onCloseMobile();
                        }}
                        className="flex-1 flex items-center gap-[9px] text-start min-w-0"
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: safeHexColor(cat.color) }}
                        />
                        <span className="truncate">{cat.name}</span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditCategory(cat);
                          }}
                          aria-label={`${t('editCategory')} ${cat.name}`}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-opacity"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <span className="text-[0.75rem] tabular-nums text-[var(--text-muted)]">
                          {cat.log_count ?? 0}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Tags */}
        <div className="mb-[20px]">
          <div
            className={`px-2 pb-1.5 flex items-center ${
              isCollapsed ? 'justify-center' : 'justify-between'
            }`}
          >
            {!isCollapsed && (
              <span className="text-[0.72rem] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                {t('tags')}
              </span>
            )}
            <button
              type="button"
              onClick={onOpenNewTag}
              aria-label={t('addTag')}
              title={t('addTag')}
              className="w-[22px] h-[22px] rounded-[6px] inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <Plus className="w-[13px] h-[13px]" />
            </button>
          </div>

          {!isCollapsed && filters.selectedTags.length > 1 && (
            <div className="px-2 mb-2 flex items-center justify-between text-xs">
              <span className="text-[var(--text-muted)]">{t('matchMode')}</span>
              <div className="flex items-center gap-1 p-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                <button
                  type="button"
                  onClick={() => onFilterChange({ tagMatchMode: 'any' })}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    filters.tagMatchMode === 'any'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('matchAny')}
                </button>
                <button
                  type="button"
                  onClick={() => onFilterChange({ tagMatchMode: 'all' })}
                  className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                    filters.tagMatchMode === 'all'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('matchAll')}
                </button>
              </div>
            </div>
          )}

          {loading && tags.length === 0 ? (
            <SidebarTagsSkeleton collapsed={isCollapsed} />
          ) : isCollapsed ? (
            <div className="space-y-0.5 flex flex-col items-center">
              {tags.slice(0, 8).map((tag) => {
                const selected = filters.selectedTags.includes(tag.name);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    onClick={() => {
                      onSelectTab('logs');
                      onToggleTagFilter(tag.name);
                    }}
                    aria-label={`#${tag.name}`}
                    title={`#${tag.name} (${tag.usage_count ?? 0})`}
                    className={`w-9 h-9 rounded-[8px] flex items-center justify-center font-mono font-bold text-sm transition-colors ${
                      selected
                        ? 'bg-[var(--bg-elevated)] ring-1 ring-[var(--border-strong)]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span style={{ color: safeHexColor(tag.color) }}>#</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-0.5">
              {tags.length === 0 ? (
                <div className="px-[10px] py-[6px] text-[0.78rem] text-[var(--text-muted)]">
                  {t('addTagsHint')}
                </div>
              ) : (
                tags.map((tag) => {
                  const selected = filters.selectedTags.includes(tag.name);
                  return (
                    <div
                      key={tag.id}
                      className={`group flex items-center justify-between gap-2 px-[10px] py-[8px] rounded-[8px] text-[0.84rem] font-medium transition-colors ${
                        selected
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectTab('logs');
                          onToggleTagFilter(tag.name);
                          onCloseMobile();
                        }}
                        className="flex-1 flex items-center gap-[9px] text-start min-w-0"
                      >
                        <span
                          className="font-mono font-bold leading-none shrink-0"
                          style={{ color: safeHexColor(tag.color) }}
                        >
                          #
                        </span>
                        <span className="truncate font-mono">{tag.name}</span>
                      </button>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditTag(tag);
                          }}
                          aria-label={`${t('editTag')} ${tag.name}`}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-opacity"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <span className="text-[0.75rem] tabular-nums text-[var(--text-muted)]">
                          {tag.usage_count ?? 0}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop collapsible sticky sidebar */}
      <aside
        className="hidden lg:block shrink-0 h-screen sticky top-0 z-40"
        data-collapsed={collapsed ? 'true' : 'false'}
      >
        {renderSidebarBody(collapsed, false)}
      </aside>

      {/* Mobile slide-over sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/55"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-50 h-full">{renderSidebarBody(false, true)}</div>
        </div>
      )}
    </>
  );
};
