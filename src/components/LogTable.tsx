import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Folder,
  Hash,
  MoreVertical,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
} from 'lucide-react';
import { getTranslator } from '../i18n/translations';
import type { Category, Language, LogEntry, Tag } from '../types/logbook';
import { formatExactTime, formatRelativeTime, safeHexColor } from '../utils/logFormatters';
import { LogTableSkeleton } from './WorkspaceSkeleton';

interface LogTableProps {
  lang: Language;
  logs: LogEntry[];
  loading: boolean;
  totalLogs: number;
  page: number;
  pageSize: number;
  categories: Category[];
  tags: Tag[];
  selectedIds: string[];
  onToggleSelect: (id: string) => void;
  onToggleSelectAll: () => void;
  onClearSelection: () => void;
  onBulkAction: (action: {
    type: 'pin' | 'unpin' | 'delete' | 'category' | 'add_tag';
    category_id?: string | null;
    tag?: string;
  }) => Promise<void> | void;
  onExportSelected: (format: 'json' | 'csv') => void;
  onCopySelected: () => Promise<boolean>;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onViewDetail: (log: LogEntry) => void;
  onEditLog: (log: LogEntry) => void;
  onTogglePin: (log: LogEntry) => void;
  onCopyMessage: (message: string) => void;
  onDeleteLog: (log: LogEntry) => void;
  onFilterCategory: (categoryId: string) => void;
  onToggleTag: (tagName: string) => void;
  onNewLog: () => void;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  activeRowIndex?: number;
  onActiveRowIndexChange?: (index: number) => void;
}

type BulkPopover = 'cat' | 'tag' | 'export' | null;
type BulkFeedback = 'pin' | 'unpin' | 'cat' | 'tag' | 'export' | 'copy' | null;

export const LogTable: React.FC<LogTableProps> = ({
  lang,
  logs,
  loading,
  totalLogs,
  page,
  pageSize,
  categories,
  tags,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onClearSelection,
  onBulkAction,
  onExportSelected,
  onCopySelected,
  onPageChange,
  onPageSizeChange,
  onViewDetail,
  onEditLog,
  onTogglePin,
  onCopyMessage,
  onDeleteLog,
  onFilterCategory,
  onToggleTag,
  onNewLog,
  hasActiveFilters,
  onClearFilters,
  activeRowIndex = -1,
  onActiveRowIndexChange,
}) => {
  const t = getTranslator(lang);
  const [openMenu, setOpenMenu] = useState<{
    log: LogEntry;
    top?: number;
    bottom?: number;
    left?: number;
    right?: number;
  } | null>(null);
  const [openBulkPop, setOpenBulkPop] = useState<BulkPopover>(null);
  const [bulkTagInput, setBulkTagInput] = useState('');
  const [feedback, setFeedback] = useState<BulkFeedback>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const bulkTagInputRef = useRef<HTMLInputElement>(null);
  const bulkBarRef = useRef<HTMLDivElement>(null);

  const flashFeedback = (kind: BulkFeedback, duration = 900) => {
    setFeedback(kind);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, duration);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (selectedIds.length === 0) {
      setOpenBulkPop(null);
      setBulkTagInput('');
    }
  }, [selectedIds.length]);

  useEffect(() => {
    if (!openBulkPop) return;
    if (openBulkPop === 'tag') {
      const id = window.setTimeout(() => bulkTagInputRef.current?.focus(), 20);
      return () => window.clearTimeout(id);
    }
  }, [openBulkPop]);

  useEffect(() => {
    if (!openBulkPop) return;
    const onPointerDown = (e: MouseEvent) => {
      if (bulkBarRef.current && !bulkBarRef.current.contains(e.target as Node)) {
        setOpenBulkPop(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenBulkPop(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openBulkPop]);

  useEffect(() => {
    if (!openMenu) return;
    const close = () => setOpenMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [openMenu]);

  useEffect(() => {
    if (activeRowIndex < 0 || activeRowIndex >= logs.length) return;
    const el = document.querySelector<HTMLElement>(`[data-log-row-index="${activeRowIndex}"]`);
    if (el && el.offsetParent !== null) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeRowIndex, logs.length]);

  const selectedLogs = logs.filter((l) => selectedIds.includes(l.id));
  const allSelectedPinned = selectedLogs.length > 0 && selectedLogs.every((l) => l.pinned);

  const handleCopySelectedClick = async () => {
    const ok = await onCopySelected();
    if (!ok) return;
    flashFeedback('copy', 1800);
  };

  const handleExportBulkClick = (format: 'json' | 'csv') => {
    setOpenBulkPop(null);
    onExportSelected(format);
    flashFeedback('export', 900);
  };

  const handleBulkPinToggle = () => {
    const actionType = allSelectedPinned ? 'unpin' : 'pin';
    flashFeedback(actionType, 900);
    void onBulkAction({ type: actionType });
  };

  const handleBulkCategorySelect = (categoryId: string | null) => {
    setOpenBulkPop(null);
    flashFeedback('cat', 900);
    void onBulkAction({ type: 'category', category_id: categoryId });
  };

  const handleBulkTagSubmit = (tagName?: string) => {
    const cleaned = (tagName ?? bulkTagInput).replace(/^#/, '').trim();
    if (!cleaned) return;
    if (!tagName) setBulkTagInput('');
    setOpenBulkPop(null);
    flashFeedback('tag', 900);
    void onBulkAction({ type: 'add_tag', tag: cleaned });
  };

  const handleToggleRowMenu = (log: LogEntry, triggerEl: HTMLButtonElement) => {
    if (openMenu?.log.id === log.id) {
      setOpenMenu(null);
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const menuWidth = 190;
    const estimatedMenuHeight = 200;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUpward = spaceBelow < estimatedMenuHeight + 8 && rect.top > spaceBelow;
    const isRtl = lang === 'fa' || getComputedStyle(document.documentElement).direction === 'rtl';

    setOpenMenu({
      log,
      ...(openUpward
        ? { bottom: Math.max(8, window.innerHeight - rect.top + 4) }
        : { top: Math.min(window.innerHeight - estimatedMenuHeight - 8, rect.bottom + 4) }),
      ...(isRtl
        ? { left: Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8)) }
        : { right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - menuWidth - 8)) }),
    });
  };

  const totalPages = Math.max(1, Math.ceil(totalLogs / pageSize));
  const startIdx = totalLogs === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = totalLogs === 0 ? 0 : Math.min(page * pageSize, totalLogs);
  const allVisibleSelected = logs.length > 0 && logs.every((l) => selectedIds.includes(l.id));

  const renderPageNumbers = () => {
    const pages: Array<number | '...'> = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i += 1) pages.push(i);
    } else if (page <= 4) {
      pages.push(1, 2, 3, 4, 5, '...', totalPages);
    } else if (page >= totalPages - 3) {
      pages.push(1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
    } else {
      pages.push(1, '...', page - 1, page, page + 1, '...', totalPages);
    }
    return pages;
  };

  return (
    <div className="space-y-3">
      {/* Sleek popover bulk actions bar matching reference HTML */}
      {selectedIds.length > 0 && (
        <div
          ref={bulkBarRef}
          className="animate-bulk-reveal flex flex-wrap items-center justify-between gap-3 bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-[10px] px-[14px] py-[9px] text-[13px]"
        >
          <div className="flex items-center gap-[10px] shrink-0">
            <span className="font-mono text-[12.5px] font-medium tabular-nums text-[var(--text-primary)]">
              <strong className="font-semibold">{selectedIds.length}</strong>{' '}
              <span className="font-sans font-normal text-[var(--text-secondary)]">
                {t('selectedCount')}
              </span>
            </span>
            <button
              type="button"
              onClick={onClearSelection}
              className="px-1 py-0.5 rounded text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] underline underline-offset-[3px]"
            >
              {t('clear')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Smart Pin / Unpin toggle */}
            <button
              type="button"
              onClick={handleBulkPinToggle}
              className={`inline-flex items-center justify-center gap-[5px] h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold border transition-colors whitespace-nowrap ${
                feedback === 'pin'
                  ? 'btn-feedback-pin'
                  : feedback === 'unpin'
                    ? 'btn-feedback-unpin'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
              }`}
            >
              {allSelectedPinned ? (
                <PinOff className="w-[13px] h-[13px]" />
              ) : (
                <Pin className="w-[13px] h-[13px]" />
              )}
              <span>{allSelectedPinned ? t('unpin') : t('pin')}</span>
            </button>

            {/* Category Popover */}
            <div className="relative inline-flex">
              <button
                type="button"
                aria-expanded={openBulkPop === 'cat'}
                onClick={() => setOpenBulkPop((p) => (p === 'cat' ? null : 'cat'))}
                className={`inline-flex items-center justify-center gap-[5px] h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold border transition-colors whitespace-nowrap ${
                  feedback === 'cat'
                    ? 'btn-feedback-category'
                    : openBulkPop === 'cat'
                      ? 'bg-[var(--bg-hover)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
                }`}
              >
                <Folder className="w-[13px] h-[13px]" />
                <span>{t('colCategory')}</span>
                <ChevronDown
                  className={`w-3 h-3 opacity-65 transition-transform ${
                    openBulkPop === 'cat' ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {openBulkPop === 'cat' && (
                <div className="animate-popover-reveal absolute top-[calc(100%+6px)] start-0 min-w-[190px] max-w-[260px] max-h-64 overflow-y-auto rounded-[9px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-[6px] shadow-[0_14px_34px_rgba(0,0,0,0.45)] z-50">
                  <button
                    type="button"
                    onClick={() => handleBulkCategorySelect(null)}
                    className="w-full flex items-center gap-2 px-[9px] py-[7px] rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] text-start"
                  >
                    <span className="w-2 h-2 rounded-full bg-[var(--text-muted)] shrink-0" />
                    <span className="truncate">{t('uncategorized')}</span>
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => handleBulkCategorySelect(cat.id)}
                      className="w-full flex items-center gap-2 px-[9px] py-[7px] rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] text-start"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: safeHexColor(cat.color) }}
                      />
                      <span className="truncate">{cat.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Tag Popover */}
            <div className="relative inline-flex">
              <button
                type="button"
                aria-expanded={openBulkPop === 'tag'}
                onClick={() => setOpenBulkPop((p) => (p === 'tag' ? null : 'tag'))}
                className={`inline-flex items-center justify-center gap-[5px] h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold border transition-colors whitespace-nowrap ${
                  feedback === 'tag'
                    ? 'btn-feedback-tag'
                    : openBulkPop === 'tag'
                      ? 'bg-[var(--bg-hover)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
                }`}
              >
                <Hash className="w-[13px] h-[13px]" />
                <span>{t('tag')}</span>
                <ChevronDown
                  className={`w-3 h-3 opacity-65 transition-transform ${
                    openBulkPop === 'tag' ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {openBulkPop === 'tag' && (
                <div className="animate-popover-reveal absolute top-[calc(100%+6px)] start-0 w-[238px] max-w-[260px] rounded-[9px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-2 shadow-[0_14px_34px_rgba(0,0,0,0.45)] z-50">
                  <form
                    className="flex items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleBulkTagSubmit();
                    }}
                  >
                    <input
                      ref={bulkTagInputRef}
                      type="text"
                      maxLength={32}
                      value={bulkTagInput}
                      onChange={(e) => setBulkTagInput(e.target.value)}
                      placeholder={t('tagNamePlaceholder')}
                      className="flex-1 min-w-0 h-[30px] px-[9px] rounded-[7px] bg-[var(--bg-canvas)] border border-[var(--border-strong)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                    />
                    <button
                      type="submit"
                      disabled={!bulkTagInput.trim()}
                      className="h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-40 whitespace-nowrap"
                    >
                      {t('add')}
                    </button>
                  </form>

                  {tags.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-[var(--border-hairline)] flex flex-wrap gap-[5px] max-h-[110px] overflow-y-auto">
                      {tags.slice(0, 8).map((tg) => (
                        <button
                          key={tg.id}
                          type="button"
                          onClick={() => handleBulkTagSubmit(tg.name)}
                          className="inline-flex items-center gap-[3px] bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] px-[7px] py-[2px] rounded-[5px] font-mono text-[11.5px]"
                        >
                          <span style={{ color: safeHexColor(tg.color) }} className="font-bold">
                            #
                          </span>
                          <span>{tg.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <span className="w-px h-[18px] bg-[var(--border-strong)] mx-0.5 shrink-0" aria-hidden="true" />

            {/* Copy JSON */}
            <button
              type="button"
              onClick={handleCopySelectedClick}
              className={`inline-flex items-center justify-center gap-[5px] h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold border transition-colors whitespace-nowrap ${
                feedback === 'copy'
                  ? 'btn-feedback-copy'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
              }`}
            >
              {feedback === 'copy' ? (
                <>
                  <Check className="w-[13px] h-[13px]" />
                  <span>{t('copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-[13px] h-[13px]" />
                  <span>{t('copySelectedJson')}</span>
                </>
              )}
            </button>

            {/* Export Popover */}
            <div className="relative inline-flex">
              <button
                type="button"
                aria-expanded={openBulkPop === 'export'}
                onClick={() => setOpenBulkPop((p) => (p === 'export' ? null : 'export'))}
                className={`inline-flex items-center justify-center gap-[5px] h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold border transition-colors whitespace-nowrap ${
                  feedback === 'export'
                    ? 'btn-feedback-export'
                    : openBulkPop === 'export'
                      ? 'bg-[var(--bg-hover)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
                }`}
              >
                <Download className="w-[13px] h-[13px]" />
                <span>{t('exportBtn')}</span>
                <ChevronDown
                  className={`w-3 h-3 opacity-65 transition-transform ${
                    openBulkPop === 'export' ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {openBulkPop === 'export' && (
                <div className="animate-popover-reveal absolute top-[calc(100%+6px)] end-0 min-w-[154px] rounded-[9px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-[6px] shadow-[0_14px_34px_rgba(0,0,0,0.45)] z-50">
                  <button
                    type="button"
                    onClick={() => handleExportBulkClick('json')}
                    className="w-full flex items-center gap-2 px-[9px] py-[7px] rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] text-start"
                  >
                    <FileText className="w-[13px] h-[13px]" />
                    <span>{t('exportJson')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportBulkClick('csv')}
                    className="w-full flex items-center gap-2 px-[9px] py-[7px] rounded-[6px] text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] text-start"
                  >
                    <FileSpreadsheet className="w-[13px] h-[13px]" />
                    <span>{t('exportCsv')}</span>
                  </button>
                </div>
              )}
            </div>

            <span className="w-px h-[18px] bg-[var(--border-strong)] mx-0.5 shrink-0" aria-hidden="true" />

            {/* Delete */}
            <button
              type="button"
              onClick={() => onBulkAction({ type: 'delete' })}
              className="btn-danger-hover inline-flex items-center justify-center gap-[5px] h-[30px] px-[10px] rounded-[7px] text-[12.5px] font-semibold border border-red-500/35 bg-[var(--danger-bg)] text-[var(--danger)] hover:bg-red-500/20 transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-[13px] h-[13px]" />
              <span>{t('delete')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main data container */}
      <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] overflow-hidden">
        {loading ? (
          <LogTableSkeleton lang={lang} rows={6} embedded />
        ) : logs.length === 0 ? (
          <div className="py-[54px] px-5 text-center flex flex-col items-center gap-2.5">
            <FileText className="w-9 h-9 text-[var(--text-muted)] stroke-[1.5]" />
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {hasActiveFilters ? t('noLogsMatch') : t('noLogsYet')}
            </h3>
            <p className="text-[0.84rem] text-[var(--text-secondary)] max-w-[360px] mb-1.5">
              {hasActiveFilters ? t('noLogsMatchSub') : t('noLogsYetSub')}
            </p>
            {hasActiveFilters ? (
              <button
                type="button"
                onClick={onClearFilters}
                className="px-[13px] py-[7px] text-[0.825rem] font-semibold rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                {t('clearFilters')}
              </button>
            ) : (
              <button
                type="button"
                onClick={onNewLog}
                className="inline-flex items-center gap-1.5 px-[13px] py-[7px] text-[0.825rem] font-semibold rounded-[8px] bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('addFirstLog')}</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Desktop table matching reference HTML layout */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full border-collapse table-fixed">
                <thead>
                  <tr className="bg-transparent border-b border-[var(--border-hairline)] text-[11.5px] font-semibold text-[var(--text-secondary)]">
                    <th className="w-[40px] py-[11px] px-3 text-start">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={onToggleSelectAll}
                        aria-label={allVisibleSelected ? t('clear') : t('selectedCount')}
                        className="w-[14px] h-[14px] rounded accent-[var(--accent)] cursor-pointer align-middle"
                      />
                    </th>
                    <th className="w-[32px] py-[11px] px-1" aria-label={t('pinned')} />
                    <th className="w-[126px] py-[11px] px-3 text-start whitespace-nowrap">
                      {t('colCategory')}
                    </th>
                    <th className="py-[11px] px-3 text-start whitespace-nowrap">
                      {t('colMessage')}
                    </th>
                    <th className="w-[164px] py-[11px] px-3 text-start whitespace-nowrap">
                      {t('colTags')}
                    </th>
                    <th className="w-[92px] py-[11px] px-3 text-start whitespace-nowrap">
                      {t('colTime')}
                    </th>
                    <th className="w-[56px] py-[11px] px-3 text-end whitespace-nowrap">
                      {t('colActions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="text-[0.84rem]">
                  {logs.map((log, idx) => {
                    const isSelected = selectedIds.includes(log.id);
                    const isActive = idx === activeRowIndex;
                    const isMenuOpen = openMenu?.log.id === log.id;
                    const isLast = idx === logs.length - 1;
                    return (
                      <tr
                        key={log.id}
                        data-log-row-index={idx}
                        data-active={isActive ? 'true' : undefined}
                        aria-selected={isActive || isSelected}
                        onFocus={() => onActiveRowIndexChange?.(idx)}
                        className={`h-[50.67px] transition-colors ${
                          !isLast ? 'border-b border-[var(--border-hairline)]' : ''
                        } ${
                          isActive
                            ? 'bg-[var(--bg-hover)] shadow-[inset_2px_0_0_var(--accent)] rtl:shadow-[inset_-2px_0_0_var(--accent)]'
                            : log.pinned
                              ? 'bg-[var(--pin-surface)] hover:bg-[var(--bg-hover)]'
                              : 'hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <td className="py-[11px] px-3 align-middle">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => onToggleSelect(log.id)}
                            aria-label={`Select log ${log.message.slice(0, 24)}`}
                            className="w-[14px] h-[14px] rounded accent-[var(--accent)] cursor-pointer align-middle"
                          />
                        </td>

                        <td className="py-[11px] px-1 align-middle">
                          <button
                            type="button"
                            onClick={() => onTogglePin(log)}
                            aria-label={log.pinned ? t('unpin') : t('pin')}
                            title={log.pinned ? t('unpin') : t('pin')}
                            className={`p-1 rounded-[6px] inline-flex transition-colors ${
                              log.pinned
                                ? 'text-[var(--pin-accent)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <Pin className="w-[15px] h-[15px]" />
                          </button>
                        </td>

                        <td className="py-[11px] px-3 align-middle">
                          {log.category_name ? (
                            <button
                              type="button"
                              onClick={() => log.category_id && onFilterCategory(log.category_id)}
                              className="inline-flex items-center gap-[7px] font-medium text-[var(--text-primary)] hover:text-[var(--accent)] whitespace-nowrap max-w-full"
                              title={log.category_name}
                            >
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: safeHexColor(log.category_color) }}
                              />
                              <span className="truncate">{log.category_name}</span>
                            </button>
                          ) : (
                            <span className="text-[var(--text-muted)]">—</span>
                          )}
                        </td>

                        <td className="py-[11px] px-3 align-middle max-w-[560px]">
                          <button
                            type="button"
                            onClick={() => onViewDetail(log)}
                            dir="auto"
                            className="w-full text-start text-[var(--text-primary)] truncate block leading-[1.45] cursor-pointer"
                            title={log.message}
                          >
                            {log.message}
                          </button>
                        </td>

                        <td className="py-[11px] px-3 align-middle">
                          {log.tags.length === 0 ? (
                            <span className="text-[var(--text-muted)]">—</span>
                          ) : (
                            <div className="flex flex-nowrap overflow-hidden items-center gap-[10px]">
                              {log.tags.map((tag) => (
                                <button
                                  key={tag.id}
                                  type="button"
                                  onClick={() => onToggleTag(tag.name)}
                                  className="inline-flex items-center gap-[2px] font-mono text-[0.77rem] font-medium text-[var(--text-primary)] hover:underline whitespace-nowrap shrink-0"
                                  title={`#${tag.name}`}
                                >
                                  <span style={{ color: safeHexColor(tag.color) }}>#</span>
                                  <span>{tag.name}</span>
                                </button>
                              ))}
                            </div>
                          )}
                        </td>

                        <td
                          className="py-[11px] px-3 align-middle text-start font-mono tabular-nums text-[0.77rem] text-[var(--text-muted)] whitespace-nowrap"
                          title={formatExactTime(log.created_at)}
                        >
                          {formatRelativeTime(log.created_at)}
                        </td>

                        <td className="py-[11px] px-3 align-middle text-end">
                          <button
                            type="button"
                            onClick={(e) => handleToggleRowMenu(log, e.currentTarget)}
                            aria-label={t('colActions')}
                            aria-haspopup="menu"
                            aria-expanded={isMenuOpen}
                            className="w-[30px] h-[30px] rounded-[7px] border border-transparent inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-hairline)]"
                          >
                            <MoreVertical className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile card layout matching reference HTML */}
            <div className="md:hidden p-3 flex flex-col gap-[10px]">
              {logs.map((log, idx) => {
                const isSelected = selectedIds.includes(log.id);
                const isActive = idx === activeRowIndex;
                return (
                  <div
                    key={log.id}
                    data-active={isActive ? 'true' : undefined}
                    onFocus={() => onActiveRowIndexChange?.(idx)}
                    className={`rounded-[10px] border bg-[var(--bg-elevated)] p-3 ${
                      isActive
                        ? 'border-[var(--accent)]'
                        : log.pinned
                          ? 'border-amber-500/45'
                          : 'border-[var(--border-hairline)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2 flex-wrap text-xs min-w-0">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => onToggleSelect(log.id)}
                          aria-label={`Select log ${log.message.slice(0, 24)}`}
                          className="w-[14px] h-[14px] rounded accent-[var(--accent)] cursor-pointer"
                        />
                        <button
                          type="button"
                          onClick={() => onTogglePin(log)}
                          aria-label={log.pinned ? t('unpin') : t('pin')}
                          className={`p-1 rounded-[6px] inline-flex ${
                            log.pinned ? 'text-[var(--pin-accent)]' : 'text-[var(--text-muted)]'
                          }`}
                        >
                          <Pin className="w-[14px] h-[14px]" />
                        </button>
                        {log.category_name ? (
                          <span className="inline-flex items-center gap-[7px] font-medium text-[var(--text-primary)] truncate">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: safeHexColor(log.category_color) }}
                            />
                            <span className="truncate">{log.category_name}</span>
                          </span>
                        ) : (
                          <span className="text-[var(--text-muted)]">{t('uncategorized')}</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => handleToggleRowMenu(log, e.currentTarget)}
                        aria-label={t('colActions')}
                        className="w-[30px] h-[30px] rounded-[7px] inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => onViewDetail(log)}
                      dir="auto"
                      className="w-full text-start text-[13.5px] leading-[1.5] text-[var(--text-primary)] mb-2 break-words"
                    >
                      {log.message}
                    </button>

                    {log.tags.length > 0 && (
                      <div className="flex flex-wrap gap-2 mb-2">
                        {log.tags.map((tag) => (
                          <button
                            key={tag.id}
                            type="button"
                            dir="ltr"
                            onClick={() => onToggleTag(tag.name)}
                            className="inline-flex items-center gap-[2px] font-mono text-[0.77rem] font-medium text-[var(--text-primary)] hover:underline"
                          >
                            <span style={{ color: safeHexColor(tag.color) }}>#</span>
                            <span>{tag.name}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-2 border-t border-[var(--border-hairline)] text-[11.5px] text-[var(--text-muted)]">
                      <span className="font-mono tabular-nums">{formatRelativeTime(log.created_at)}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3 text-[0.8rem] text-[var(--text-secondary)]">
          <span>
            {t('showing')} <span className="tabular-nums text-[var(--text-primary)]">{startIdx}</span>{' '}
            {t('to')} <span className="tabular-nums text-[var(--text-primary)]">{endIdx}</span>{' '}
            {t('of')} <span className="tabular-nums text-[var(--text-primary)]">{totalLogs}</span>{' '}
            {t('logsWord')}
          </span>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
              className="inline-flex items-center gap-1 px-[10px] py-[5px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[0.78rem] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              {lang === 'fa' ? (
                <ChevronRight className="w-3.5 h-3.5" />
              ) : (
                <ChevronLeft className="w-3.5 h-3.5" />
              )}
              <span>{t('prev')}</span>
            </button>

            <div className="hidden sm:flex items-center gap-1.5">
              {renderPageNumbers().map((p, idx) =>
                p === '...' ? (
                  <span key={`e-${idx}`} className="px-1.5 text-[var(--text-muted)]">
                    …
                  </span>
                ) : (
                  <button
                    key={p}
                    type="button"
                    onClick={() => onPageChange(p)}
                    className={`min-w-[30px] h-[30px] px-2 rounded-[7px] text-[0.8rem] tabular-nums inline-flex items-center justify-center transition-colors ${
                      p === page
                        ? 'bg-[var(--accent)] border border-[var(--accent)] text-white font-semibold'
                        : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {p}
                  </button>
                )
              )}
            </div>

            <button
              type="button"
              disabled={page >= totalPages || totalLogs === 0}
              onClick={() => onPageChange(page + 1)}
              className="inline-flex items-center gap-1 px-[10px] py-[5px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[0.78rem] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <span>{t('next')}</span>
              {lang === 'fa' ? (
                <ChevronLeft className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="page-size-select">{t('perPage')}</label>
            <select
              id="page-size-select"
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className="px-[10px] py-[6px] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] text-[0.825rem]"
            >
              <option value={10}>10</option>
              <option value={20}>20</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>
      </div>

      {/* Row action menu matching reference HTML order */}
      {openMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={() => setOpenMenu(null)}
              aria-hidden="true"
            />
            <div
              role="menu"
              style={{
                top: openMenu.top,
                bottom: openMenu.bottom,
                left: openMenu.left,
                right: openMenu.right,
              }}
              className="animate-popover-reveal fixed z-50 min-w-[190px] rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-[6px] shadow-[0_14px_35px_rgba(0,0,0,0.35)] text-start"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openMenu.log;
                  setOpenMenu(null);
                  onViewDetail(target);
                }}
                className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-start"
              >
                <Eye className="w-[13px] h-[13px]" />
                <span>{t('viewDetails')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openMenu.log;
                  setOpenMenu(null);
                  onCopyMessage(target.message);
                }}
                className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-start"
              >
                <Copy className="w-[13px] h-[13px]" />
                <span>{t('copy')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openMenu.log;
                  setOpenMenu(null);
                  onTogglePin(target);
                }}
                className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-start"
              >
                {openMenu.log.pinned ? (
                  <PinOff className="w-[13px] h-[13px]" />
                ) : (
                  <Pin className="w-[13px] h-[13px]" />
                )}
                <span>{openMenu.log.pinned ? t('unpin') : t('pin')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openMenu.log;
                  setOpenMenu(null);
                  onEditLog(target);
                }}
                className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-start"
              >
                <Pencil className="w-[13px] h-[13px]" />
                <span>{t('edit')}</span>
              </button>
              <div className="h-px bg-[var(--border-hairline)] my-1" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = openMenu.log;
                  setOpenMenu(null);
                  onDeleteLog(target);
                }}
                className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--danger)] hover:bg-[var(--bg-hover)] text-start"
              >
                <Trash2 className="w-[13px] h-[13px]" />
                <span>{t('delete')}</span>
              </button>
            </div>
          </>,
          document.body
        )}
    </div>
  );
};
