import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Keyboard,
  LogOut,
  Menu,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings,
  X,
} from 'lucide-react';
import {
  ApiError,
  bulkLogsAction,
  changePassword,
  changeUsername,
  createCategory,
  createLog,
  createTag,
  deleteCategory,
  deleteLog,
  deleteTag,
  setPassword,
  downloadExportLogs,
  downloadSelectedLogs,
  fetchSupabaseSchema,
  fetchWorkspace,
  getActiveCloudProvider,
  importLogs,
  logout,
  restoreSession,
  setActiveCloudProvider,
  setPasswordChangeRequiredHandler,
  setUnauthorizedHandler,
  subscribeAuthEvents,
  togglePinLog,
  updateCategory,
  updateLog,
  updateTag,
} from './api/client';
import { AuthScreen } from './components/AuthScreen';
import { BrandLogo } from './components/BrandLogo';
import { MandatoryPasswordChangeScreen } from './components/MandatoryPasswordChangeScreen';
import { LogTable } from './components/LogTable';
import {
  AccountModal,
  ConfirmModal,
  KeyboardShortcutsModal,
  LogDetailModal,
  LogEditorModal,
  TaxonomyModal,
} from './components/Modals';
import { Sidebar } from './components/Sidebar';
import { StatsView } from './components/StatsView';
import { WorkspaceShellSkeleton } from './components/WorkspaceSkeleton';
import { getTranslator } from './i18n/translations';
import type {
  Category,
  CloudProviderId,
  ImportResult,
  Language,
  LogEntry,
  LogFilters,
  LogStats,
  Tag,
  ThemeId,
  UserSession,
} from './types/logbook';
import {
  MANDATORY_PASSWORD_CHANGE_PATH,
  normalizeAppPathname,
  resolveAuthRoute,
} from './utils/authRouteGuard';
import { getProviderSchemaHintKeys } from './utils/cloudProvider';
import {
  getShortcutKey,
  hasOpenDialog,
  isEditableTarget,
  isPlainKeyEvent,
  nextActiveRowIndex,
} from './utils/keyboard';
import { serializeSelectedLogsToJSON } from './utils/logFormatters';

const EMPTY_FILTERS: LogFilters = {
  q: '',
  categoryId: '',
  selectedTags: [],
  tagMatchMode: 'any',
  dateFrom: '',
  pinnedOnly: false,
};

interface ToastItem {
  id: number;
  message: string;
  kind: 'ok' | 'error' | 'info';
}

type PendingDeleteState =
  | { kind: 'single_log'; log: LogEntry }
  | { kind: 'bulk_logs'; ids: string[] }
  | { kind: 'category'; category: Category }
  | { kind: 'tag'; tag: Tag }
  | null;

export default function App() {
  const [theme, setTheme] = useState<ThemeId>(() => {
    try {
      const saved = localStorage.getItem('logbook_theme') as ThemeId | null;
      if (
        saved === 'dark' ||
        saved === 'midnight' ||
        saved === 'forest' ||
        saved === 'royal' ||
        saved === 'warm' ||
        saved === 'light'
      ) {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'dark';
  });

  const [lang, setLang] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem('logbook_lang') as Language | null;
      if (saved === 'en' || saved === 'fa') return saved;
    } catch {
      // ignore
    }
    return 'en';
  });

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('logbook_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const t = useMemo(() => getTranslator(lang), [lang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('logbook_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
    try {
      localStorage.setItem('logbook_lang', lang);
    } catch {
      // ignore
    }
  }, [lang]);

  const handleToggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('logbook_sidebar_collapsed', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const [provider, setProvider] = useState<CloudProviderId>(() => getActiveCloudProvider());
  const [user, setUser] = useState<UserSession | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState<string | null>(null);
  const sessionRequestIdRef = useRef<number>(0);
  const [pathname, setPathname] = useState<string>(() =>
    typeof window !== 'undefined' ? normalizeAppPathname(window.location.pathname) : '/'
  );
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const [categories, setCategories] = useState<Category[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [pagedLogs, setPagedLogs] = useState<LogEntry[]>([]);
  const [totalLogsCount, setTotalLogsCount] = useState<number>(0);
  const [stats, setStats] = useState<LogStats | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [refreshingLogs, setRefreshingLogs] = useState(false);
  const [justRefreshed, setJustRefreshed] = useState(false);
  const refreshFlashTimerRef = useRef<number | null>(null);

  const [filters, setFilters] = useState<LogFilters>(EMPTY_FILTERS);
  const [searchDraft, setSearchDraft] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const [editingLog, setEditingLog] = useState<LogEntry | null | undefined>(undefined);
  const [detailLog, setDetailLog] = useState<LogEntry | null>(null);
  const [taxonomyModal, setTaxonomyModal] = useState<{
    kind: 'category' | 'tag';
    item: Category | Tag | null;
  } | null>(null);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDeleteState>(null);
  const [activeRowIndex, setActiveRowIndex] = useState<number>(-1);
  const [supabaseSqlPrompt, setSupabaseSqlPrompt] = useState<string | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const lastWorkspaceFetchAtRef = useRef<number>(0);
  const isFetchingWorkspaceRef = useRef<boolean>(false);

  const pushToast = useCallback((message: string, kind: 'ok' | 'error' | 'info' = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev, { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3200);
  }, []);

  const clearWorkspaceState = useCallback(() => {
    setPagedLogs([]);
    setTotalLogsCount(0);
    setStats(null);
    setCategories([]);
    setTags([]);
    setFilters(EMPTY_FILTERS);
    setSearchDraft('');
    setSelectedIds([]);
    setEditingLog(undefined);
    setDetailLog(null);
    setTaxonomyModal(null);
    setAccountModalOpen(false);
    setPendingDelete(null);
    setUserMenuOpen(false);
    setMobileSidebarOpen(false);
  }, []);

  const navigateTo = useCallback((targetPath: string, replace = false) => {
    const normalized = normalizeAppPathname(targetPath);
    if (typeof window !== 'undefined') {
      const current = normalizeAppPathname(window.location.pathname);
      if (current !== normalized) {
        if (replace) {
          window.history.replaceState(null, '', normalized);
        } else {
          window.history.pushState(null, '', normalized);
        }
      }
    }
    setPathname(normalized);
  }, []);

  useEffect(() => {
    const syncPath = () => {
      setPathname(normalizeAppPathname(window.location.pathname));
    };
    window.addEventListener('popstate', syncPath);
    window.addEventListener('hashchange', syncPath);
    return () => {
      window.removeEventListener('popstate', syncPath);
      window.removeEventListener('hashchange', syncPath);
    };
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((reason) => {
      const msg = reason && reason.trim() ? reason.trim() : getTranslator(lang)('sessionExpired');
      setSessionExpiredMessage(msg);
      setUser(null);
      clearWorkspaceState();
      pushToast(msg, 'error');
    });
  }, [pushToast, lang, clearWorkspaceState]);

  useEffect(() => {
    setPasswordChangeRequiredHandler(() => {
      setUser((prev) => (prev ? { ...prev, must_change_password: true } : prev));
      clearWorkspaceState();
      navigateTo(MANDATORY_PASSWORD_CHANGE_PATH, true);
    });
  }, [clearWorkspaceState, navigateTo]);

  const handleChangeProvider = useCallback(
    (nextProvider: CloudProviderId) => {
      const normalized = setActiveCloudProvider(nextProvider);
      setProvider(normalized);
      setUser(null);
      setSessionExpiredMessage(null);
      clearWorkspaceState();
      setSupabaseSqlPrompt(null);
      setPage(1);
      const requestId = ++sessionRequestIdRef.current;
      setRestoringSession(true);
      restoreSession(normalized)
        .then((resumedUser) => {
          if (sessionRequestIdRef.current !== requestId) return;
          setUser(resumedUser);
        })
        .finally(() => {
          if (sessionRequestIdRef.current === requestId) {
            setRestoringSession(false);
          }
        });
    },
    [clearWorkspaceState]
  );

  // Restore active provider session on page load & sync sign-out across tabs
  useEffect(() => {
    const requestId = ++sessionRequestIdRef.current;
    restoreSession(getActiveCloudProvider())
      .then((resumedUser) => {
        if (sessionRequestIdRef.current !== requestId) return;
        setUser(resumedUser);
      })
      .finally(() => {
        if (sessionRequestIdRef.current === requestId) setRestoringSession(false);
      });

    const unsubscribe = subscribeAuthEvents((signedOutProvider) => {
      if (signedOutProvider !== getActiveCloudProvider()) return;
      setUser(null);
      clearWorkspaceState();
    });

    return () => {
      sessionRequestIdRef.current += 1;
      unsubscribe();
    };
  }, [clearWorkspaceState]);

  const routeState = useMemo(
    () =>
      resolveAuthRoute({
        restoringSession,
        user,
        pathname,
      }),
    [restoringSession, user, pathname]
  );

  useEffect(() => {
    if ('redirectTo' in routeState && routeState.redirectTo) {
      navigateTo(routeState.redirectTo, true);
    }
  }, [routeState, navigateTo]);

  const activeTab: 'logs' | 'stats' = routeState.kind === 'workspace' ? routeState.tab : 'logs';
  const setActiveTab = useCallback(
    (tab: 'logs' | 'stats') => {
      if (user?.must_change_password) {
        navigateTo(MANDATORY_PASSWORD_CHANGE_PATH, true);
        return;
      }
      navigateTo(tab === 'stats' ? '/stats' : '/');
    },
    [user, navigateTo]
  );

  const handleApiError = useCallback(
    async (err: unknown, fallback: string) => {
      if (err instanceof ApiError && err.code === 'SCHEMA_MISSING') {
        try {
          const res = await fetchSupabaseSchema();
          setSupabaseSqlPrompt(res.sql);
        } catch {
          // ignore
        }
      }
      pushToast(err instanceof Error ? err.message : fallback, 'error');
    },
    [pushToast]
  );

  const loadWorkspaceData = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (!user || user.must_change_password) return;
      isFetchingWorkspaceRef.current = true;
      if (!options.silent) {
        setLoadingLogs(true);
      }
      try {
        const snapshot = await fetchWorkspace({
          ...filters,
          page,
          pageSize,
        });
        lastWorkspaceFetchAtRef.current = Date.now();
        setCategories(snapshot.categories || []);
        setTags(snapshot.tags || []);
        setPagedLogs(snapshot.logs || []);
        setTotalLogsCount(snapshot.total_count ?? (snapshot.logs ? snapshot.logs.length : 0));
        setStats(snapshot.stats || null);
      } catch (err) {
        await handleApiError(err, 'Failed to load workspace data');
      } finally {
        isFetchingWorkspaceRef.current = false;
        if (!options.silent) {
          setLoadingLogs(false);
        }
      }
    },
    [user, filters, page, pageSize, handleApiError]
  );

  useEffect(() => {
    if (user && !user.must_change_password) {
      loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  // Sync silently when the user returns to the browser tab or window (min 3s cooldown)
  useEffect(() => {
    if (!user || user.must_change_password) return;

    const syncOnReturn = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (isFetchingWorkspaceRef.current) return;
      if (Date.now() - lastWorkspaceFetchAtRef.current < 3000) return;
      void loadWorkspaceData({ silent: true });
    };

    document.addEventListener('visibilitychange', syncOnReturn);
    window.addEventListener('focus', syncOnReturn);
    return () => {
      document.removeEventListener('visibilitychange', syncOnReturn);
      window.removeEventListener('focus', syncOnReturn);
    };
  }, [user, loadWorkspaceData]);

  useEffect(() => {
    return () => {
      if (refreshFlashTimerRef.current !== null) {
        window.clearTimeout(refreshFlashTimerRef.current);
      }
    };
  }, []);

  const handleManualRefresh = async () => {
    if (refreshingLogs) return;
    setRefreshingLogs(true);
    try {
      await loadWorkspaceData({ silent: true });
      setJustRefreshed(true);
      if (refreshFlashTimerRef.current !== null) {
        window.clearTimeout(refreshFlashTimerRef.current);
      }
      refreshFlashTimerRef.current = window.setTimeout(() => {
        setJustRefreshed(false);
        refreshFlashTimerRef.current = null;
      }, 1500);
    } finally {
      setRefreshingLogs(false);
    }
  };

  // Clamp page if filtered total shrinks
  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(totalLogsCount / pageSize));
    if (page > maxPage) setPage(maxPage);
  }, [totalLogsCount, page, pageSize]);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => {
        if (prev.q === searchDraft) return prev;
        setPage(1);
        return { ...prev, q: searchDraft };
      });
    }, 180);
    return () => clearTimeout(timer);
  }, [searchDraft]);

  useEffect(() => {
    setActiveRowIndex((prev) => (prev >= pagedLogs.length ? pagedLogs.length - 1 : prev));
  }, [pagedLogs.length]);

  useEffect(() => {
    setActiveRowIndex(-1);
  }, [activeTab, page]);

  // Layout-independent keyboard shortcuts (safe with English & Persian keyboard layouts)
  useEffect(() => {
    if (!user || user.must_change_password) return;
    const totalPages = Math.max(1, Math.ceil(totalLogsCount / pageSize));

    const onKeyDown = (e: KeyboardEvent) => {
      if (hasOpenDialog()) return;

      // Ctrl/Cmd+K focuses search from anywhere outside modals
      if ((e.metaKey || e.ctrlKey) && !e.altKey && getShortcutKey(e) === 'k') {
        e.preventDefault();
        if (activeTab !== 'logs') setActiveTab('logs');
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }

      // Escape inside search clears draft first, otherwise blurs
      if (e.key === 'Escape' && e.target === searchInputRef.current) {
        e.preventDefault();
        if (searchDraft) {
          setSearchDraft('');
        } else {
          searchInputRef.current?.blur();
        }
        return;
      }

      if (isEditableTarget(e.target)) return;

      if (e.key === 'Escape') {
        if (userMenuOpen) {
          e.preventDefault();
          setUserMenuOpen(false);
        } else if (selectedIds.length > 0) {
          e.preventDefault();
          setSelectedIds([]);
        } else if (activeRowIndex >= 0) {
          e.preventDefault();
          setActiveRowIndex(-1);
        }
        return;
      }

      if (!isPlainKeyEvent(e)) return;

      const key = getShortcutKey(e);
      if (key === '?') {
        e.preventDefault();
        setShortcutsModalOpen(true);
        return;
      }
      if (key === '/') {
        e.preventDefault();
        if (activeTab !== 'logs') setActiveTab('logs');
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
        return;
      }
      if (key === 'n') {
        e.preventDefault();
        setEditingLog(null);
        return;
      }
      if (key === 'r') {
        e.preventDefault();
        handleManualRefresh();
        return;
      }
      if (key === '1') {
        e.preventDefault();
        setActiveTab('logs');
        return;
      }
      if (key === '2') {
        e.preventDefault();
        setActiveTab('stats');
        return;
      }

      if (activeTab !== 'logs') return;

      if (key === 'f') {
        e.preventDefault();
        setPage(1);
        setSelectedIds([]);
        setFilters((prev) => ({ ...prev, pinnedOnly: !prev.pinnedOnly }));
        return;
      }
      if (key === '[' && page > 1) {
        e.preventDefault();
        setPage((p) => Math.max(1, p - 1));
        return;
      }
      if (key === ']' && page < totalPages) {
        e.preventDefault();
        setPage((p) => Math.min(totalPages, p + 1));
        return;
      }

      if (pagedLogs.length === 0) return;

      if (key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveRowIndex((prev) => nextActiveRowIndex(prev, 1, pagedLogs.length));
        return;
      }
      if (key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveRowIndex((prev) => nextActiveRowIndex(prev, -1, pagedLogs.length));
        return;
      }

      const activeLog = activeRowIndex >= 0 ? pagedLogs[activeRowIndex] : undefined;
      if (!activeLog) return;

      if (e.key === 'Enter') {
        const el = e.target as HTMLElement | null;
        if (el?.tagName === 'BUTTON' || el?.tagName === 'A') return;
        e.preventDefault();
        setDetailLog(activeLog);
      } else if (key === 'e') {
        e.preventDefault();
        setEditingLog(activeLog);
      } else if (key === 'p') {
        e.preventDefault();
        void handleTogglePin(activeLog);
      } else if (key === 'x') {
        e.preventDefault();
        setSelectedIds((prev) =>
          prev.includes(activeLog.id)
            ? prev.filter((id) => id !== activeLog.id)
            : [...prev, activeLog.id]
        );
      } else if (key === 'c') {
        e.preventDefault();
        void handleCopyText(activeLog.message);
      } else if (e.key === 'Delete') {
        e.preventDefault();
        handleRequestDeleteLog(activeLog);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    user,
    activeTab,
    page,
    pageSize,
    totalLogsCount,
    pagedLogs,
    activeRowIndex,
    searchDraft,
    userMenuOpen,
    selectedIds.length,
  ]);

  const handleFilterChange = (patch: Partial<LogFilters>) => {
    setPage(1);
    setSelectedIds([]);
    setFilters((prev) => ({ ...prev, ...patch }));
  };

  const handleToggleTagFilter = (tagName: string) => {
    setPage(1);
    setSelectedIds([]);
    setFilters((prev) => {
      const exists = prev.selectedTags.includes(tagName);
      return {
        ...prev,
        selectedTags: exists
          ? prev.selectedTags.filter((item) => item !== tagName)
          : [...prev.selectedTags, tagName],
      };
    });
  };

  const handleClearFilters = () => {
    setSearchDraft('');
    setPage(1);
    setSelectedIds([]);
    setFilters(EMPTY_FILTERS);
  };

  const hasActiveFilters = useMemo(() => {
    return Boolean(
      filters.q ||
        filters.categoryId ||
        filters.selectedTags.length > 0 ||
        filters.dateFrom ||
        filters.pinnedOnly
    );
  }, [filters]);

  const handleSaveLog = async (payload: {
    id?: string;
    message: string;
    category_id: string | null;
    tags: string[];
    pinned: boolean;
  }) => {
    try {
      if (payload.id) {
        await updateLog(payload.id, {
          message: payload.message,
          category_id: payload.category_id,
          tags: payload.tags,
          pinned: payload.pinned,
        });
      } else {
        await createLog({
          message: payload.message,
          category_id: payload.category_id,
          tags: payload.tags,
          pinned: payload.pinned,
        });
      }

      pushToast(payload.id ? t('logUpdated') : t('logAdded'), 'ok');
      if (!payload.id) setPage(1);
      await loadWorkspaceData();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SCHEMA_MISSING') {
        try {
          const res = await fetchSupabaseSchema();
          setSupabaseSqlPrompt(res.sql);
        } catch {
          // ignore
        }
      }
      throw err;
    }
  };

  const handleTogglePin = async (log: LogEntry) => {
    try {
      await togglePinLog(log.id);
      await loadWorkspaceData();
      pushToast(log.pinned ? t('unpinnedToast') : t('pinnedToast'), 'ok');
    } catch (err) {
      await handleApiError(err, 'Failed to toggle pin');
    }
  };

  const handleRequestDeleteLog = (log: LogEntry) => {
    setPendingDelete({ kind: 'single_log', log });
  };

  const handleBulkAction = async (action: {
    type: 'pin' | 'unpin' | 'delete' | 'category' | 'add_tag';
    category_id?: string | null;
    tag?: string;
  }) => {
    if (action.type === 'delete') {
      if (selectedIds.length === 0) return;
      setPendingDelete({ kind: 'bulk_logs', ids: [...selectedIds] });
      return;
    }
    try {
      const res = await bulkLogsAction({ ids: selectedIds, ...action });
      setSelectedIds([]);
      await loadWorkspaceData();
      pushToast(`${t('bulkUpdatedPrefix')} ${res.affected}`, 'ok');
    } catch (err) {
      await handleApiError(err, 'Bulk update failed');
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    if (pendingDelete.kind === 'single_log') {
      const targetId = pendingDelete.log.id;
      await deleteLog(targetId);
      setSelectedIds((prev) => prev.filter((id) => id !== targetId));
      if (detailLog?.id === targetId) {
        setDetailLog(null);
      }
      setPendingDelete(null);
      await loadWorkspaceData();
      pushToast(t('logDeleted'), 'ok');
      return;
    }

    if (pendingDelete.kind === 'bulk_logs') {
      const res = await bulkLogsAction({ ids: pendingDelete.ids, type: 'delete' });
      setSelectedIds([]);
      setPendingDelete(null);
      await loadWorkspaceData();
      pushToast(`${t('bulkUpdatedPrefix')} ${res.affected}`, 'ok');
      return;
    }

    if (pendingDelete.kind === 'category') {
      const catId = pendingDelete.category.id;
      await deleteCategory(catId);
      if (filters.categoryId === catId) {
        setFilters((prev) => ({ ...prev, categoryId: '' }));
      }
      if (taxonomyModal?.kind === 'category' && taxonomyModal.item?.id === catId) {
        setTaxonomyModal(null);
      }
      setPendingDelete(null);
      pushToast(t('categoryDeleted'), 'ok');
      await loadWorkspaceData();
      return;
    }

    const tagId = pendingDelete.tag.id;
    const tagName = pendingDelete.tag.name;
    await deleteTag(tagId);
    if (filters.selectedTags.includes(tagName)) {
      setFilters((prev) => ({
        ...prev,
        selectedTags: prev.selectedTags.filter((item) => item !== tagName),
      }));
    }
    if (taxonomyModal?.kind === 'tag' && taxonomyModal.item?.id === tagId) {
      setTaxonomyModal(null);
    }
    setPendingDelete(null);
    pushToast(t('tagDeleted'), 'ok');
    await loadWorkspaceData();
  };

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(t('copiedClipboard'), 'ok');
    } catch {
      pushToast(t('unableCopy'), 'error');
    }
  };

  const handleExportSelected = (format: 'json' | 'csv') => {
    const selectedLogs = pagedLogs.filter((l) => selectedIds.includes(l.id));
    if (selectedLogs.length === 0) return;
    downloadSelectedLogs(format, selectedLogs, categories);
    pushToast(`${t('exportedLabel')} ${format.toUpperCase()} (${selectedLogs.length})`, 'ok');
  };

  const handleCopySelected = async (): Promise<boolean> => {
    const selectedLogs = pagedLogs.filter((l) => selectedIds.includes(l.id));
    if (selectedLogs.length === 0) return false;
    const jsonPayload = serializeSelectedLogsToJSON(selectedLogs, categories);
    try {
      await navigator.clipboard.writeText(jsonPayload);
      return true;
    } catch {
      pushToast(t('unableCopy'), 'error');
      return false;
    }
  };

  const handleSaveTaxonomy = async (name: string, color: string, id?: string) => {
    if (!taxonomyModal) return;
    try {
      if (taxonomyModal.kind === 'category') {
        if (id) await updateCategory(id, name, color);
        else await createCategory(name, color);
      } else {
        if (id) await updateTag(id, name, color);
        else await createTag(name, color);
      }
      pushToast(taxonomyModal.kind === 'category' ? t('categorySaved') : t('tagSaved'), 'ok');
      await loadWorkspaceData();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'SCHEMA_MISSING') {
        try {
          const res = await fetchSupabaseSchema();
          setSupabaseSqlPrompt(res.sql);
        } catch {
          // ignore
        }
      }
      throw err;
    }
  };

  const handleRequestDeleteTaxonomy = (id: string) => {
    if (!taxonomyModal) return;
    if (taxonomyModal.kind === 'category') {
      const cat = categories.find((item) => item.id === id);
      if (cat) setPendingDelete({ kind: 'category', category: cat });
    } else {
      const tg = tags.find((item) => item.id === id);
      if (tg) setPendingDelete({ kind: 'tag', tag: tg });
    }
  };

  const handleImport = async (
    format: 'json' | 'csv',
    input: { file?: File; content?: string }
  ): Promise<ImportResult> => {
    const res = await importLogs(format, input, tags);
    await loadWorkspaceData();
    if (res.imported > 0) {
      pushToast(
        res.imported === 1
          ? t('importSingleSuccessTitle')
          : `${res.imported} ${t('importSuccessTitle')}`,
        'ok'
      );
    } else if (res.skipped > 0 && res.failed === 0) {
      pushToast(t('importNoneAddedDuplicates'), 'info');
    } else {
      pushToast(t('importFailedTitle'), 'error');
    }
    return res;
  };

  const handleExport = async (format: 'json' | 'csv') => {
    try {
      await downloadExportLogs(format, categories, filters);
      pushToast(`${t('exportedLabel')} ${format.toUpperCase()}`, 'ok');
    } catch (err) {
      await handleApiError(err, 'Export failed');
    }
  };

  const handleLogout = async () => {
    setUserMenuOpen(false);
    sessionRequestIdRef.current += 1;
    setSessionExpiredMessage(null);
    await logout();
    setUser(null);
    clearWorkspaceState();
    navigateTo('/', true);
  };

  if (routeState.kind === 'loading') {
    return (
      <WorkspaceShellSkeleton
        lang={lang}
        collapsed={sidebarCollapsed}
        isStatsRoute={pathname === '/stats'}
        provider={provider}
      />
    );
  }

  if (routeState.kind === 'auth' || !user) {
    return (
      <AuthScreen
        theme={theme}
        lang={lang}
        provider={provider}
        onChangeProvider={handleChangeProvider}
        initialPath={pathname}
        onNavigate={navigateTo}
        onChangeTheme={setTheme}
        onChangeLang={setLang}
        sessionExpiredMessage={sessionExpiredMessage}
        onClearSessionExpiredMessage={() => setSessionExpiredMessage(null)}
        onAuthenticated={(loggedInUser) => {
          sessionRequestIdRef.current += 1;
          setSessionExpiredMessage(null);
          clearWorkspaceState();
          setUser(loggedInUser);
          setPage(1);
          navigateTo(loggedInUser.must_change_password ? MANDATORY_PASSWORD_CHANGE_PATH : '/', true);
        }}
      />
    );
  }

  if (routeState.kind === 'mandatory_password_change') {
    return (
      <MandatoryPasswordChangeScreen
        user={user}
        theme={theme}
        lang={lang}
        onChangeTheme={setTheme}
        onChangeLang={setLang}
        onPasswordChanged={(updatedUser) => {
          setUser(updatedUser);
          setPage(1);
          navigateTo('/', true);
          pushToast(t('passwordUpdated'), 'ok');
        }}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <Sidebar
        lang={lang}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        categories={categories}
        tags={tags}
        filters={filters}
        totalLogsCount={stats?.total_logs ?? totalLogsCount}
        pinnedCount={stats?.pinned_logs ?? 0}
        onFilterChange={handleFilterChange}
        onToggleTagFilter={handleToggleTagFilter}
        onOpenNewCategory={() => setTaxonomyModal({ kind: 'category', item: null })}
        onEditCategory={(cat) => setTaxonomyModal({ kind: 'category', item: cat })}
        onOpenNewTag={() => setTaxonomyModal({ kind: 'tag', item: null })}
        onEditTag={(tag) => setTaxonomyModal({ kind: 'tag', item: tag })}
        collapsed={sidebarCollapsed}
        onToggleCollapse={handleToggleSidebarCollapse}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        loading={loadingLogs}
        provider={provider}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top bar (64px sticky matching sidebar header) */}
        <header className="sticky top-0 z-30 h-[64px] shrink-0 px-3 sm:px-6 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-[10px] min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label={t('openNavigation')}
              className="lg:hidden w-[30px] h-[30px] rounded-[7px] border border-transparent inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-hairline)]"
            >
              <Menu className="w-[18px] h-[18px]" />
            </button>
            <BrandLogo size={26} className="lg:hidden" />
            <h1 className="text-[0.95rem] sm:text-[1.05rem] font-bold tracking-[-0.015em] text-[var(--text-primary)] truncate">
              {activeTab === 'stats'
                ? t('statistics')
                : filters.pinnedOnly
                  ? t('pinned')
                  : filters.categoryId
                    ? categories.find((c) => c.id === filters.categoryId)?.name || t('categoryLabel')
                    : t('allLogs')}
            </h1>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setEditingLog(null)}
              className="btn-add-log inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-[13px] py-[6px] sm:py-[7px] rounded-[8px] text-[0.78rem] sm:text-[0.825rem] font-semibold border border-[var(--accent)] bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] hover:border-[var(--accent-hover)] whitespace-nowrap shrink-0"
            >
              <Plus className="plus-glyph w-3.5 h-3.5 stroke-[2.5]" />
              <span className="sm:hidden">{t('addShort')}</span>
              <span className="hidden sm:inline">{t('addLog')}</span>
            </button>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshingLogs}
              aria-label={t('refreshLogs')}
              title={t('refreshLogs')}
              className={`inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-[13px] py-[6px] sm:py-[7px] rounded-[8px] text-[0.78rem] sm:text-[0.825rem] font-semibold border transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                justRefreshed
                  ? 'refresh-done border-emerald-500/45 bg-emerald-500/10 text-emerald-400'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
              }`}
            >
              {justRefreshed ? (
                <Check className="w-[14px] h-[14px] shrink-0" />
              ) : (
                <RefreshCw className={`w-[14px] h-[14px] shrink-0 ${refreshingLogs ? 'animate-spin' : ''}`} />
              )}
              <span className="hidden sm:inline">{t('refreshLogs')}</span>
            </button>

            {/* User account menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setUserMenuOpen((v) => !v)}
                aria-expanded={userMenuOpen}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-[13px] py-[6px] sm:py-[7px] rounded-[8px] text-[0.78rem] sm:text-[0.825rem] font-semibold border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] whitespace-nowrap shrink-0"
              >
                <span className="max-w-[96px] truncate">{user.username}</span>
                <ChevronDown className="w-[13px] h-[13px] text-[var(--text-secondary)]" />
              </button>

              {userMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setUserMenuOpen(false)}
                    aria-hidden="true"
                  />
                  <div className="absolute end-0 top-[calc(100%+6px)] z-50 min-w-[190px] rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-surface)] p-[6px] shadow-[0_14px_35px_rgba(0,0,0,0.35)] animate-popover-reveal">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setAccountModalOpen(true);
                      }}
                      className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-start"
                    >
                      <Settings className="w-[14px] h-[14px] text-[var(--text-secondary)]" />
                      <span>{t('settings')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        setShortcutsModalOpen(true);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] text-start"
                    >
                      <span className="inline-flex items-center gap-2">
                        <Keyboard className="w-[14px] h-[14px] text-[var(--text-secondary)]" />
                        <span>{t('keyboardShortcuts')}</span>
                      </span>
                      <kbd aria-hidden="true" dir="ltr" className="kbd-cap">?</kbd>
                    </button>
                    <div className="h-px bg-[var(--border-hairline)] my-1" />
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="w-full flex items-center gap-2 px-[10px] py-[8px] rounded-[6px] text-[0.82rem] text-[var(--danger)] hover:bg-[var(--bg-hover)] text-start"
                    >
                      <LogOut className="w-[14px] h-[14px]" />
                      <span>{t('signOut')}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        {/* Main Workspace Content */}
        <main className="flex-1 px-[14px] py-[14px] sm:px-6 sm:pt-5 sm:pb-7 max-w-[1480px] w-full mx-auto space-y-4">
          {supabaseSqlPrompt && (() => {
            const schemaHintKeys = getProviderSchemaHintKeys(provider);
            return (
              <div className="p-4 rounded-[12px] border border-amber-500/40 bg-amber-500/10 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-semibold text-amber-300">{t(schemaHintKeys.title)}.</span>{' '}
                  <span className="text-[var(--text-secondary)]">{t(schemaHintKeys.desc)}</span>
                </div>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(supabaseSqlPrompt);
                  pushToast(t('copiedClipboard'), 'ok');
                }}
                className="px-3 py-1.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-strong)] font-medium hover:bg-[var(--bg-hover)]"
              >
                {t('copySqlSchema')}
              </button>
              </div>
            );
          })()}

          {activeTab === 'logs' ? (
            <>
              {/* Filter Bar */}
              <div className="rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 flex flex-wrap items-center gap-[10px]">
                <div className="relative flex-1 min-w-[220px] flex items-center">
                  <Search className="w-[15px] h-[15px] absolute start-[11px] text-[var(--text-muted)] pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    maxLength={200}
                    value={searchDraft}
                    onChange={(e) => setSearchDraft(e.target.value)}
                    placeholder={t('searchPlaceholder')}
                    aria-label={t('searchPlaceholder')}
                    aria-keyshortcuts="/ Control+k Meta+k"
                    className="w-full ps-[34px] pe-10 py-[8px] text-[0.84rem] rounded-[8px] bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  {!searchDraft && (
                    <kbd
                      aria-hidden="true"
                      dir="ltr"
                      className="kbd-cap absolute end-2.5 hidden sm:inline-flex pointer-events-none"
                    >
                      /
                    </kbd>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-[10px]">
                  <select
                    aria-label={t('allCategories')}
                    value={filters.categoryId}
                    onChange={(e) => handleFilterChange({ categoryId: e.target.value })}
                    className="px-[10px] py-[8px] text-[0.825rem] rounded-[8px] bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                  >
                    <option value="">{t('allCategories')}</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>

                  <input
                    type="date"
                    dir="ltr"
                    aria-label="Filter from date"
                    value={filters.dateFrom}
                    onChange={(e) => handleFilterChange({ dateFrom: e.target.value })}
                    className="px-[10px] py-[8px] text-[0.825rem] rounded-[8px] bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                  />

                  <button
                    type="button"
                    onClick={() => handleFilterChange({ pinnedOnly: !filters.pinnedOnly })}
                    className={`inline-flex items-center gap-1.5 px-[13px] py-[7px] text-[0.825rem] font-semibold rounded-[8px] border transition-colors whitespace-nowrap ${
                      filters.pinnedOnly
                        ? 'border-amber-500/50 bg-amber-500/10 text-[var(--pin-accent)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <Pin className="w-[14px] h-[14px]" />
                    <span>{t('pinned')}</span>
                  </button>

                  {hasActiveFilters && (
                    <button
                      type="button"
                      onClick={handleClearFilters}
                      className="inline-flex items-center gap-1 px-2 py-[7px] text-[0.8rem] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>{t('clear')}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Active Tag Filter Strip */}
              {filters.selectedTags.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 px-1 text-xs">
                  <span className="text-[var(--text-muted)]">{t('filteringByTags')}</span>
                  {filters.selectedTags.map((tagName) => (
                    <button
                      key={tagName}
                      type="button"
                      onClick={() => handleToggleTagFilter(tagName)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] font-mono text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <span dir="ltr" className="inline-flex items-center">
                        <span className="text-[var(--accent)]">#</span>
                        <span>{tagName}</span>
                      </span>
                      <X className="w-3 h-3 text-[var(--text-muted)]" />
                    </button>
                  ))}
                  {filters.selectedTags.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        handleFilterChange({
                          tagMatchMode: filters.tagMatchMode === 'any' ? 'all' : 'any',
                        })
                      }
                      className="text-xs text-[var(--accent)] hover:underline ms-1"
                    >
                      {t('modeMatchPrefix')}{' '}
                      {filters.tagMatchMode === 'any' ? t('matchAny') : t('matchAll')}
                    </button>
                  )}
                </div>
              )}

              <LogTable
                lang={lang}
                logs={pagedLogs}
                loading={loadingLogs}
                totalLogs={totalLogsCount}
                page={page}
                pageSize={pageSize}
                categories={categories}
                tags={tags}
                selectedIds={selectedIds}
                onToggleSelect={(id) =>
                  setSelectedIds((prev) =>
                    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                  )
                }
                onToggleSelectAll={() => {
                  const allSelected =
                    pagedLogs.length > 0 && pagedLogs.every((l) => selectedIds.includes(l.id));
                  setSelectedIds(allSelected ? [] : pagedLogs.map((l) => l.id));
                }}
                onClearSelection={() => setSelectedIds([])}
                onBulkAction={handleBulkAction}
                onExportSelected={handleExportSelected}
                onCopySelected={handleCopySelected}
                onPageChange={setPage}
                onPageSizeChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
                onViewDetail={setDetailLog}
                onEditLog={setEditingLog}
                onTogglePin={handleTogglePin}
                onCopyMessage={handleCopyText}
                onDeleteLog={handleRequestDeleteLog}
                onFilterCategory={(catId) =>
                  handleFilterChange({
                    categoryId: filters.categoryId === catId ? '' : catId,
                  })
                }
                onToggleTag={handleToggleTagFilter}
                onNewLog={() => setEditingLog(null)}
                hasActiveFilters={hasActiveFilters}
                onClearFilters={handleClearFilters}
                activeRowIndex={activeRowIndex}
                onActiveRowIndexChange={setActiveRowIndex}
              />
            </>
          ) : (
            <StatsView
              lang={lang}
              stats={stats}
              loading={loadingLogs}
              onFilterCategory={(catId) => {
                setActiveTab('logs');
                handleFilterChange({ categoryId: catId });
              }}
              onFilterTag={(tagName) => {
                setActiveTab('logs');
                handleFilterChange({ selectedTags: [tagName] });
              }}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      {editingLog !== undefined && (
        <LogEditorModal
          lang={lang}
          log={editingLog}
          categories={categories}
          availableTags={tags}
          onClose={() => setEditingLog(undefined)}
          onSave={handleSaveLog}
        />
      )}

      {detailLog && (
        <LogDetailModal
          lang={lang}
          log={detailLog}
          closeOnEscape={!pendingDelete}
          onClose={() => setDetailLog(null)}
          onEdit={(l) => setEditingLog(l)}
          onTogglePin={async (l) => {
            await handleTogglePin(l);
            setDetailLog((prev) => (prev ? { ...prev, pinned: !prev.pinned } : null));
          }}
          onDelete={handleRequestDeleteLog}
          onCopy={handleCopyText}
          onFilterTag={handleToggleTagFilter}
        />
      )}

      {accountModalOpen && (
        <AccountModal
          lang={lang}
          onChangeLang={setLang}
          username={user.username}
          email={user.email}
          hasPassword={user.has_password !== false}
          theme={theme}
          onChangeTheme={setTheme}
          onChangeUsername={async (nextUsername) => {
            const res = await changeUsername(nextUsername);
            if (res.user) {
              setUser(res.user);
            } else {
              setUser((prev) => (prev ? { ...prev, username: nextUsername } : prev));
            }
          }}
          onChangePassword={async (cur, next) => {
            const res = await changePassword(cur, next);
            if (res.user) {
              setUser(res.user);
            } else {
              setUser((prev) => (prev ? { ...prev, has_password: true, must_change_password: false } : prev));
            }
          }}
          onSetPassword={async (next) => {
            const res = await setPassword(next);
            if (res.user) {
              setUser(res.user);
            } else {
              setUser((prev) => (prev ? { ...prev, has_password: true, must_change_password: false } : prev));
            }
          }}
          categories={categories}
          tags={tags}
          hasActiveFilters={hasActiveFilters}
          exportCount={totalLogsCount}
          onOpenNewCategory={() => setTaxonomyModal({ kind: 'category', item: null })}
          onEditCategory={(cat) => setTaxonomyModal({ kind: 'category', item: cat })}
          onDeleteCategory={(cat) => setPendingDelete({ kind: 'category', category: cat })}
          onOpenNewTag={() => setTaxonomyModal({ kind: 'tag', item: null })}
          onEditTag={(tg) => setTaxonomyModal({ kind: 'tag', item: tg })}
          onDeleteTag={(tg) => setPendingDelete({ kind: 'tag', tag: tg })}
          onImport={handleImport}
          onExport={handleExport}
          onWebhookSent={loadWorkspaceData}
          onNotify={pushToast}
          supabaseSql={supabaseSqlPrompt || undefined}
          provider={provider}
          closeOnEscape={!pendingDelete && !taxonomyModal}
          onClose={() => setAccountModalOpen(false)}
        />
      )}

      {taxonomyModal && (
        <TaxonomyModal
          lang={lang}
          kind={taxonomyModal.kind}
          item={taxonomyModal.item}
          closeOnEscape={!pendingDelete}
          onClose={() => setTaxonomyModal(null)}
          onSave={handleSaveTaxonomy}
          onDelete={handleRequestDeleteTaxonomy}
        />
      )}

      {pendingDelete && (
        <ConfirmModal
          lang={lang}
          title={t('confirmDeleteTitle')}
          message={
            pendingDelete.kind === 'single_log'
              ? t('confirmDeleteSingleLog')
              : pendingDelete.kind === 'bulk_logs'
                ? `${t('confirmDeleteBulkLogsPrefix')} ${pendingDelete.ids.length} ${t('confirmDeleteBulkLogsSuffix')}`
                : pendingDelete.kind === 'category'
                  ? `${t('confirmDeleteCategory')} (${pendingDelete.category.name})`
                  : `${t('confirmDeleteTag')} (#${pendingDelete.tag.name})`
          }
          preview={pendingDelete.kind === 'single_log' ? pendingDelete.log.message : undefined}
          onCancel={() => setPendingDelete(null)}
          onConfirm={handleConfirmDelete}
        />
      )}

      {shortcutsModalOpen && (
        <KeyboardShortcutsModal
          lang={lang}
          onClose={() => setShortcutsModalOpen(false)}
        />
      )}

      {/* Toast stack */}
      <div className="fixed bottom-5 end-5 z-[70] flex flex-col gap-2 pointer-events-none">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`pointer-events-auto px-[14px] py-[10px] rounded-[9px] border text-[0.82rem] shadow-[0_10px_25px_rgba(0,0,0,0.3)] ${
              item.kind === 'error'
                ? 'bg-[var(--bg-surface)] border-red-500/40 text-[var(--danger)]'
                : item.kind === 'ok'
                  ? 'bg-[var(--bg-surface)] border-emerald-500/40 text-[var(--success)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-strong)] text-[var(--text-primary)]'
            }`}
          >
            {item.message}
          </div>
        ))}
      </div>
    </div>
  );
}
