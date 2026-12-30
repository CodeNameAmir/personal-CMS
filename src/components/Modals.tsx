import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileUp,
  Folder,
  Hash,
  Info,
  KeyRound,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Send,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import {
  createApiToken,
  deleteApiToken,
  getActiveCloudProvider,
  getLoadedConfig,
  listApiTokens,
  sendWebhookLog,
} from '../api/client';
import { getTranslator } from '../i18n/translations';
import type {
  ApiTokenRecord,
  Category,
  CloudProviderId,
  CreatedApiToken,
  ImportResult,
  Language,
  LogEntry,
  Tag,
  ThemeId,
} from '../types/logbook';
import {
  buildRpcEndpoint,
  getProviderProfile,
  getProviderSchemaHintKeys,
  getProviderStorageLabelKey,
} from '../utils/cloudProvider';
import {
  CATEGORY_PALETTE,
  MAX_CATEGORY_NAME_LENGTH,
  MAX_LOG_MESSAGE_LENGTH,
  MAX_PASSWORD_LENGTH,
  MAX_TAGS_PER_LOG,
  MIN_PASSWORD_LENGTH,
  TAG_PALETTE,
  formatExactTime,
  formatRelativeTime,
  isValidHexColor,
  parseImportCSV,
  parseImportJSON,
  parseTagInput,
  safeHexColor,
} from '../utils/logFormatters';
import {
  getFocusableElements,
  getShortcutKey,
  isEditableTarget,
  isPlainKeyEvent,
  isSubmitCombo,
  trapFocusInContainer,
} from '../utils/keyboard';

interface ModalShellProps {
  title: string;
  closeLabel: string;
  onClose: () => void;
  maxWidth?: string;
  zIndexClass?: string;
  closeOnEscape?: boolean;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

const ModalShell: React.FC<ModalShellProps> = ({
  title,
  closeLabel,
  onClose,
  maxWidth = 'max-w-lg',
  zIndexClass = 'z-50',
  closeOnEscape = true,
  children,
  footer,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const container = dialogRef.current;
    if (container) {
      const autoFocusEl = container.querySelector<HTMLElement>('[data-autofocus]');
      if (autoFocusEl) {
        autoFocusEl.focus();
      } else {
        const focusable = getFocusableElements(container);
        if (focusable.length > 0) {
          focusable[0].focus();
        } else {
          container.focus();
        }
      }
    }
    return () => {
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const container = dialogRef.current;
      if (!container) return;
      const allDialogs = document.querySelectorAll('[role="dialog"]');
      const isTopmost = allDialogs.length === 0 || allDialogs[allDialogs.length - 1] === container.parentElement;
      if (!isTopmost) return;

      if (e.key === 'Tab') {
        trapFocusInContainer(e, container);
        return;
      }
      if (closeOnEscape && e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeOnEscape, onClose]);

  return (
    <div
      className={`fixed inset-0 ${zIndexClass} flex items-center justify-center bg-[var(--modal-backdrop)] backdrop-blur-[2px] p-4`}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="fixed inset-0" onClick={onClose} aria-hidden="true" />
      <div
        ref={dialogRef}
        tabIndex={-1}
        className={`relative z-10 w-full ${maxWidth} max-h-[90vh] flex flex-col rounded-[14px] border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[0_24px_60px_rgba(0,0,0,0.45)] overflow-hidden outline-none`}
      >
        <div className="flex items-center justify-between px-[22px] pt-[20px] pb-[14px] border-b border-[var(--border-hairline)]">
          <h2 className="text-[1.05rem] font-bold text-[var(--text-primary)]">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="w-[30px] h-[30px] rounded-[7px] border border-transparent inline-flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-hairline)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-[22px] overflow-y-auto flex-1">{children}</div>
        {footer && (
          <div className="px-[22px] py-3.5 border-t border-[var(--border-hairline)] flex items-center justify-end gap-2 bg-[var(--bg-surface)]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

/* ---------------- Confirmation Modal ---------------- */
interface ConfirmModalProps {
  lang: Language;
  title?: string;
  message: string;
  preview?: string;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  lang,
  title,
  message,
  preview,
  confirmLabel,
  onCancel,
  onConfirm,
}) => {
  const t = getTranslator(lang);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');

  const handleConfirm = async () => {
    setError('');
    setConfirming(true);
    try {
      await onConfirm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
      setConfirming(false);
    }
  };

  return (
    <ModalShell
      title={title || t('confirmDeleteTitle')}
      closeLabel={t('closeModal')}
      onClose={confirming ? () => {} : onCancel}
      maxWidth="max-w-md"
      zIndexClass="z-[60]"
      closeOnEscape={!confirming}
      footer={
        <>
          <button
            type="button"
            data-autofocus
            disabled={confirming}
            onClick={onCancel}
            className="px-4 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
          >
            {t('cancel')}
          </button>
          <button
            type="button"
            disabled={confirming}
            onClick={handleConfirm}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-lg bg-red-600 text-white hover:bg-red-500 disabled:opacity-50 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{confirming ? t('deleting') : confirmLabel || t('delete')}</span>
          </button>
        </>
      }
    >
      <div className="space-y-3.5">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-red-500/10 border border-red-500/25 text-red-400 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-4 h-4" />
          </div>
          <p className="text-sm text-[var(--text-primary)] leading-relaxed pt-1">{message}</p>
        </div>

        {preview && (
          <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-secondary)] font-mono line-clamp-3 break-words">
            {preview}
          </div>
        )}

        {error && (
          <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 border border-red-500/30 text-red-400">
            {error}
          </div>
        )}
      </div>
    </ModalShell>
  );
};

/* ---------------- Log Editor Modal ---------------- */
interface LogEditorModalProps {
  lang: Language;
  log: LogEntry | null;
  categories: Category[];
  availableTags: Tag[];
  onClose: () => void;
  onSave: (payload: {
    id?: string;
    message: string;
    category_id: string | null;
    tags: string[];
    pinned: boolean;
  }) => Promise<void>;
}

export const LogEditorModal: React.FC<LogEditorModalProps> = ({
  lang,
  log,
  categories,
  availableTags,
  onClose,
  onSave,
}) => {
  const t = getTranslator(lang);
  const defaultCatId =
    log?.category_id ||
    categories.find((c) => c.name.toLowerCase() === 'general')?.id ||
    categories[0]?.id ||
    '';

  const [message, setMessage] = useState(log?.message || '');
  const [categoryId, setCategoryId] = useState(defaultCatId);
  const [selectedTags, setSelectedTags] = useState<string[]>(log ? log.tags.map((tg) => tg.name) : []);
  const [tagDraft, setTagDraft] = useState('');
  const [pinned, setPinned] = useState(Boolean(log?.pinned));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const addTagToken = (raw: string) => {
    const parsed = parseTagInput(raw);
    if (parsed.length === 0) return;
    setSelectedTags((prev) => Array.from(new Set([...prev, ...parsed])).slice(0, MAX_TAGS_PER_LOG));
    setTagDraft('');
  };

  const handleTagDraftChange = (value: string) => {
    if (value.includes(',') || value.includes('،')) {
      const normalized = value.replace(/،/g, ',');
      const parts = normalized.split(',');
      const trailing = parts.pop() || '';
      const completed = parseTagInput(parts.join(','));
      if (completed.length > 0) {
        setSelectedTags((prev) => Array.from(new Set([...prev, ...completed])).slice(0, MAX_TAGS_PER_LOG));
      }
      setTagDraft(trailing);
      return;
    }
    setTagDraft(value);
  };

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      if (tagDraft.trim()) addTagToken(tagDraft);
    } else if (e.key === 'Backspace' && !tagDraft && selectedTags.length > 0) {
      setSelectedTags((prev) => prev.slice(0, -1));
    }
  };

  const draftNeedle = parseTagInput(tagDraft)[0] || '';
  const suggestedTags = availableTags.filter(
    (tg) => !selectedTags.includes(tg.name) && (!draftNeedle || tg.name.includes(draftNeedle))
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!message.trim()) {
      setError(t('logMessageRequired'));
      return;
    }

    const extra = tagDraft.trim() ? parseTagInput(tagDraft) : [];
    const finalTags = Array.from(new Set([...selectedTags, ...extra])).slice(0, MAX_TAGS_PER_LOG);

    setSaving(true);
    try {
      await onSave({
        id: log?.id,
        message: message.trim(),
        category_id: categoryId || null,
        tags: finalTags,
        pinned,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save log');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={log ? t('editLog') : t('newLog')}
      closeLabel={t('closeModal')}
      onClose={onClose}
      maxWidth="max-w-xl"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="log-editor-form"
            disabled={saving}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors"
          >
            <span>{saving ? t('saving') : t('saveLog')}</span>
            <kbd
              aria-hidden="true"
              dir="ltr"
              className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono bg-white/15 text-white/90 leading-none"
            >
              Ctrl+↵
            </kbd>
          </button>
        </>
      }
    >
      <form
        id="log-editor-form"
        onSubmit={handleSubmit}
        onKeyDown={(e) => {
          if (isSubmitCombo(e) && !saving) {
            e.preventDefault();
            (e.currentTarget as HTMLFormElement).requestSubmit();
          }
        }}
        className="space-y-4"
      >
        <div>
          <label htmlFor="log-msg-input" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
            {t('messageLabel')}
          </label>
          <textarea
            id="log-msg-input"
            data-autofocus
            dir="auto"
            rows={5}
            maxLength={MAX_LOG_MESSAGE_LENGTH}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t('messagePlaceholder')}
            className="w-full px-3.5 py-2.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] font-mono leading-relaxed"
            required
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="log-cat-select" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              {t('categoryLabel')}
            </label>
            <select
              id="log-cat-select"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            >
              <option value="">{t('uncategorized')}</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end pb-1">
            <label className="inline-flex items-center gap-2.5 cursor-pointer select-none text-sm text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
                className="w-4 h-4 rounded accent-[var(--pin-accent)]"
              />
              <Pin className="w-4 h-4 text-[var(--pin-accent)]" />
              <span>{t('pinToTop')}</span>
            </label>
          </div>
        </div>

        {/* Advanced Tag Editor */}
        <div>
          <label htmlFor="log-tag-input" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
            {t('tagsInputLabel')}
          </label>
          <div className="p-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] focus-within:border-[var(--accent)] flex flex-wrap items-center gap-1.5">
            {selectedTags.map((tagName) => (
              <span
                key={tagName}
                dir="ltr"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-xs font-mono text-[var(--text-primary)]"
              >
                <span className="text-[var(--accent)]">#</span>
                <span>{tagName}</span>
                <button
                  type="button"
                  onClick={() => setSelectedTags((prev) => prev.filter((item) => item !== tagName))}
                  aria-label={`${t('remove')} ${tagName}`}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)] ms-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            <input
              id="log-tag-input"
              type="text"
              value={tagDraft}
              onChange={(e) => handleTagDraftChange(e.target.value)}
              onKeyDown={handleTagKeyDown}
              placeholder={selectedTags.length === 0 ? t('tagsInputPlaceholder') : t('tagsAddMore')}
              className="flex-1 min-w-[120px] bg-transparent text-xs font-mono text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none px-1 py-0.5"
            />
          </div>

          {suggestedTags.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[var(--text-muted)] me-1">{t('existingTags')}</span>
              {suggestedTags.slice(0, 10).map((tg) => (
                <button
                  key={tg.id}
                  type="button"
                  dir="ltr"
                  onClick={() => addTagToken(tg.name)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[11px] font-mono text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <span style={{ color: safeHexColor(tg.color) }}>#</span>
                  <span>{tg.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {error && (
          <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 border border-red-500/30 text-red-400">
            {error}
          </div>
        )}
      </form>
    </ModalShell>
  );
};

/* ---------------- Log Detail Modal ---------------- */
interface LogDetailModalProps {
  lang: Language;
  log: LogEntry;
  closeOnEscape?: boolean;
  onClose: () => void;
  onEdit: (log: LogEntry) => void;
  onTogglePin: (log: LogEntry) => void;
  onDelete: (log: LogEntry) => void;
  onCopy: (text: string) => void;
  onFilterTag: (tagName: string) => void;
}

export const LogDetailModal: React.FC<LogDetailModalProps> = ({
  lang,
  log,
  closeOnEscape = true,
  onClose,
  onEdit,
  onTogglePin,
  onDelete,
  onCopy,
  onFilterTag,
}) => {
  const t = getTranslator(lang);
  const [copiedDetail, setCopiedDetail] = useState(false);

  const handleCopyDetail = () => {
    onCopy(log.message);
    setCopiedDetail(true);
    window.setTimeout(() => setCopiedDetail(false), 1800);
  };

  useEffect(() => {
    if (!closeOnEscape) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isPlainKeyEvent(e) || isEditableTarget(e.target)) return;
      const key = getShortcutKey(e);
      if (key === 'e') {
        e.preventDefault();
        onEdit(log);
      } else if (key === 'p') {
        e.preventDefault();
        onTogglePin(log);
      } else if (key === 'c') {
        e.preventDefault();
        handleCopyDetail();
      } else if (e.key === 'Delete') {
        e.preventDefault();
        onDelete(log);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeOnEscape, log, onEdit, onTogglePin, onDelete]);

  return (
    <ModalShell
      title={t('logDetails')}
      closeLabel={t('closeModal')}
      onClose={onClose}
      maxWidth="max-w-2xl"
      closeOnEscape={closeOnEscape}
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => onDelete(log)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t('delete')}</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopyDetail}
              className={`inline-grid items-center justify-items-center px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                copiedDetail
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span
                aria-hidden={copiedDetail}
                className={`col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-[opacity,transform] duration-200 ${
                  copiedDetail ? 'opacity-0 scale-90 pointer-events-none' : 'opacity-100 scale-100'
                }`}
              >
                <Copy className="w-3.5 h-3.5 shrink-0" />
                <span>{t('copyText')}</span>
              </span>
              <span
                aria-hidden={!copiedDetail}
                className={`col-start-1 row-start-1 inline-flex items-center gap-1.5 transition-[opacity,transform] duration-200 ${
                  copiedDetail ? 'opacity-100 scale-100' : 'opacity-0 scale-90 pointer-events-none'
                }`}
              >
                <Check className="w-3.5 h-3.5 shrink-0 animate-copy-pop" />
                <span>{t('copied')}</span>
              </span>
            </button>
            <button
              type="button"
              onClick={() => onTogglePin(log)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]"
            >
              {log.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
              <span>{log.pinned ? t('unpin') : t('pin')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(log);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)]"
            >
              <Pencil className="w-3.5 h-3.5" />
              <span>{t('edit')}</span>
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-[110px_1fr] gap-y-2.5 text-xs">
          <span className="text-[var(--text-muted)]">{t('colCategory')}</span>
          <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
            <span
              className="w-2.5 h-2.5 rounded-full"
              style={{ backgroundColor: safeHexColor(log.category_color) }}
            />
            <span>{log.category_name || t('uncategorized')}</span>
          </span>

          <span className="text-[var(--text-muted)]">{t('createdLabel')}</span>
          <span className="font-mono tabular-nums text-[var(--text-primary)]">
            {formatExactTime(log.created_at)}
          </span>

          <span className="text-[var(--text-muted)]">{t('statusLabel')}</span>
          <span className="text-[var(--text-primary)]">
            {log.pinned ? t('pinnedToTop') : t('standardEntry')}
          </span>

          <span className="text-[var(--text-muted)]">{t('colTags')}</span>
          <div className="flex flex-wrap gap-2">
            {log.tags.length === 0 ? (
              <span className="text-[var(--text-muted)]">{t('none')}</span>
            ) : (
              log.tags.map((tg) => (
                <button
                  key={tg.id}
                  type="button"
                  dir="ltr"
                  onClick={() => {
                    onFilterTag(tg.name);
                    onClose();
                  }}
                  className="font-mono text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <span style={{ color: safeHexColor(tg.color) }}>#</span>
                  {tg.name}
                </button>
              ))
            )}
          </div>
        </div>

        <div
          dir="auto"
          className="p-4 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-sm leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words max-h-72 overflow-y-auto"
        >
          {log.message}
        </div>
      </div>
    </ModalShell>
  );
};

/* ---------------- Category / Tag Color Modal ---------------- */
interface TaxonomyModalProps {
  lang: Language;
  kind: 'category' | 'tag';
  item: Category | Tag | null;
  closeOnEscape?: boolean;
  onClose: () => void;
  onSave: (name: string, color: string, id?: string) => Promise<void>;
  onDelete?: (id: string) => Promise<void> | void;
}

export const TaxonomyModal: React.FC<TaxonomyModalProps> = ({
  lang,
  kind,
  item,
  closeOnEscape = true,
  onClose,
  onSave,
  onDelete,
}) => {
  const t = getTranslator(lang);
  const palette = kind === 'category' ? CATEGORY_PALETTE : TAG_PALETTE;
  const [name, setName] = useState(item?.name || '');
  const [color, setColor] = useState(item?.color || palette[0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) {
      setError(t('nameRequired'));
      return;
    }
    if (!isValidHexColor(color)) {
      setError(t('invalidHexColor'));
      return;
    }
    setSaving(true);
    try {
      await onSave(name.trim(), color.trim(), item?.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = () => {
    if (!item || !onDelete) return;
    onDelete(item.id);
  };

  const modalTitle =
    kind === 'category'
      ? item
        ? t('editCategory')
        : t('newCategory')
      : item
        ? t('editTag')
        : t('newTag');

  return (
    <ModalShell
      title={modalTitle}
      closeLabel={t('closeModal')}
      onClose={onClose}
      maxWidth="max-w-md"
      zIndexClass="z-[55]"
      closeOnEscape={closeOnEscape}
      footer={
        <div className="w-full flex items-center justify-between">
          <div>
            {item && onDelete && (
              <button
                type="button"
                disabled={saving}
                onClick={handleDelete}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-red-500/30 text-red-400 hover:bg-red-500/10"
              >
                {t('delete')}
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="taxonomy-form"
              disabled={saving}
              className="px-4 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {saving ? t('saving') : t('save')}
            </button>
          </div>
        </div>
      }
    >
      <form id="taxonomy-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="tax-name" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
            {kind === 'category' ? t('categoryName') : t('tagName')}
          </label>
          <div className="relative">
            {kind === 'tag' && (
              <Hash className="w-3.5 h-3.5 absolute start-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
            )}
            <input
              id="tax-name"
              data-autofocus
              type="text"
              maxLength={kind === 'category' ? MAX_CATEGORY_NAME_LENGTH : 32}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={kind === 'category' ? 'Deployment' : 'production'}
              className={`w-full py-2 pe-3 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)] ${
                kind === 'tag' ? 'ps-8 font-mono' : 'ps-3'
              }`}
              required
            />
          </div>
        </div>

        <div>
          <span className="block text-xs font-medium text-[var(--text-secondary)] mb-2">{t('colorLabel')}</span>
          <div className="flex items-center gap-3 mb-3">
            <input
              type="color"
              aria-label={t('colorLabel')}
              value={safeHexColor(color, palette[0])}
              onChange={(e) => setColor(e.target.value)}
              className="w-10 h-9 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] cursor-pointer"
            />
            <input
              type="text"
              dir="ltr"
              aria-label="Hex color code"
              value={color}
              onChange={(e) => setColor(e.target.value)}
              maxLength={7}
              className="w-28 px-3 py-1.5 text-xs font-mono rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)]"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {palette.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                aria-label={`Select color ${c}`}
                className={`w-6 h-6 rounded-full transition-transform ${
                  color.toLowerCase() === c.toLowerCase()
                    ? 'ring-2 ring-white ring-offset-2 ring-offset-[var(--bg-surface)] scale-110'
                    : ''
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        {error && (
          <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 border border-red-500/30 text-red-400">
            {error}
          </div>
        )}
      </form>
    </ModalShell>
  );
};

/* ---------------- Reusable Import Panel & Modal ---------------- */
interface ImportPanelProps {
  lang: Language;
  initialFormat?: 'json' | 'csv';
  onImport: (format: 'json' | 'csv', input: { file?: File; content?: string }) => Promise<ImportResult>;
  renderAction?: (triggerUpload: () => void, importing: boolean) => React.ReactNode;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(2)} MB`;
}

const ImportPanel: React.FC<ImportPanelProps> = ({
  lang,
  initialFormat = 'json',
  onImport,
  renderAction,
}) => {
  const t = getTranslator(lang);
  const [format, setFormat] = useState<'json' | 'csv'>(initialFormat);
  const [file, setFile] = useState<File | null>(null);
  const [fileText, setFileText] = useState('');
  const [pasted, setPasted] = useState('');
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const resultContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (result) {
      resultContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [result]);

  const rawSource = file ? fileText : pasted;

  const prePreview = useMemo(() => {
    const trimmed = rawSource.trim();
    if (!trimmed) return null;
    const parsed = format === 'csv' ? parseImportCSV(trimmed) : parseImportJSON(trimmed);
    const categories = Array.from(new Set(parsed.records.map((r) => r.category)));
    const tags = Array.from(new Set(parsed.records.flatMap((r) => r.tags)));
    const pinnedCount = parsed.records.filter((r) => r.pinned).length;
    return {
      records: parsed.records,
      errors: parsed.errors,
      categories,
      tags,
      pinnedCount,
    };
  }, [rawSource, format]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0] || null;
    setError('');
    setResult(null);
    setFile(selected);
    if (!selected) {
      setFileText('');
      return;
    }
    const lowerName = selected.name.toLowerCase();
    if (lowerName.endsWith('.csv')) {
      setFormat('csv');
    } else if (lowerName.endsWith('.json')) {
      setFormat('json');
    }
    try {
      const content = await selected.text();
      setFileText(content);
    } catch {
      setFileText('');
    }
  };

  const handleClearFile = () => {
    setFile(null);
    setFileText('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleUpload = async () => {
    setError('');
    setResult(null);
    if (!file && !pasted.trim()) {
      setError(t('importEmptyError'));
      return;
    }
    setImporting(true);
    try {
      const res = await onImport(format, file ? { file } : { content: pasted });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const totalCount = result
    ? result.total ?? result.imported + result.skipped + result.failed
    : 0;

  const resultHeadline = result
    ? result.imported === 1
      ? t('importSingleSuccessTitle')
      : result.imported > 1
        ? `${result.imported} ${t('importSuccessTitle')}`
        : result.skipped > 0 && result.failed === 0
          ? t('importNoneAddedDuplicates')
          : t('importFailedTitle')
    : '';

  return (
    <div className="space-y-4">
      <div>
        <label htmlFor="import-format" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
          {t('formatLabel')}
        </label>
        <select
          id="import-format"
          value={format}
          onChange={(e) => setFormat(e.target.value as 'json' | 'csv')}
          className="w-full px-3 py-2 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)]"
        >
          <option value="json">JSON</option>
          <option value="csv">CSV</option>
        </select>
      </div>

      <div>
        <label htmlFor="import-file" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
          {t('selectFileLabel')}
        </label>
        <input
          ref={fileInputRef}
          id="import-file"
          type="file"
          accept=".json,.csv,text/csv,application/json"
          onChange={handleFileChange}
          className="w-full text-xs text-[var(--text-secondary)] file:me-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-[var(--border-hairline)] file:bg-[var(--bg-elevated)] file:text-xs file:font-medium file:text-[var(--text-primary)]"
        />
        {file && (
          <div className="mt-2 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[var(--text-muted)] shrink-0">{t('importFileSelected')}:</span>
              <span dir="ltr" className="font-mono text-[var(--text-primary)] truncate">
                {file.name}
              </span>
              <span dir="ltr" className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                ({formatFileSize(file.size)})
              </span>
            </div>
            <button
              type="button"
              onClick={handleClearFile}
              className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
            >
              {t('clear')}
            </button>
          </div>
        )}
      </div>

      <div>
        <label htmlFor="import-paste" className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
          {t('orPasteRaw')} {format.toUpperCase()}
        </label>
        <textarea
          id="import-paste"
          dir="ltr"
          rows={4}
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          placeholder={
            format === 'json'
              ? '[{"message": "Deployed v2", "category": "Deployment", "tags": ["prod"], "pinned": true}]'
              : 'category,tags,pinned,message\nDeployment,prod;nginx,true,"Reloaded config"'
          }
          className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)]"
        />
      </div>

      {/* Live pre-import parse preview */}
      {prePreview && !result && (
        <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-[var(--text-primary)]">
              {t('importReadySummaryPrefix')}{' '}
              <span className="font-mono tabular-nums text-[var(--accent)] font-semibold">
                {prePreview.records.length}
              </span>{' '}
              {t('logsWord')}
            </span>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-secondary)]">
              <span>
                {t('categories')}:{' '}
                <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                  {prePreview.categories.length}
                </strong>
              </span>
              <span>
                {t('tags')}:{' '}
                <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                  {prePreview.tags.length}
                </strong>
              </span>
              {prePreview.pinnedCount > 0 && (
                <span>
                  {t('importPinnedDetected')}:{' '}
                  <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                    {prePreview.pinnedCount}
                  </strong>
                </span>
              )}
            </div>
          </div>
          {prePreview.categories.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {prePreview.categories.slice(0, 6).map((cat) => (
                <span
                  key={cat}
                  className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)]"
                >
                  {cat}
                </span>
              ))}
              {prePreview.categories.length > 6 && (
                <span className="text-[11px] text-[var(--text-muted)]">
                  +{prePreview.categories.length - 6}
                </span>
              )}
            </div>
          )}
          {prePreview.errors.length > 0 && (
            <div className="pt-1.5 border-t border-[var(--border-hairline)] text-[11px] text-amber-400 space-y-0.5 max-h-20 overflow-y-auto">
              {prePreview.errors.slice(0, 5).map((errItem, idx) => (
                <div key={idx}>{errItem}</div>
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 border border-red-500/30 text-red-400">
          {error}
        </div>
      )}

      {renderAction ? (
        renderAction(handleUpload, importing)
      ) : (
        <div className="flex justify-end">
          <button
            type="button"
            disabled={importing}
            onClick={handleUpload}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
          >
            <FileUp className="w-3.5 h-3.5" />
            <span>{importing ? t('importing') : t('importData')}</span>
          </button>
        </div>
      )}

      {result && (
        <div
          ref={resultContainerRef}
          className="p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-strong)] space-y-3 text-xs animate-copy-pop"
        >
          {/* Prominent Status Banner */}
          <div
            className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg border text-xs font-medium ${
              result.imported > 0
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                : result.skipped > 0 && result.failed === 0
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-400'
                  : 'bg-red-500/10 border-red-500/30 text-red-400'
            }`}
          >
            {result.imported > 0 ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : result.skipped > 0 && result.failed === 0 ? (
              <Info className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{resultHeadline}</span>
          </div>

          {/* 4-Column Stat Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="px-2.5 py-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-hairline)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('importTotalRecords')}</div>
              <div className="mt-0.5 text-sm font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                {totalCount}
              </div>
            </div>
            <div className="px-2.5 py-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-hairline)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('importedLabel')}</div>
              <div className="mt-0.5 text-sm font-mono tabular-nums font-semibold text-emerald-400">
                {result.imported}
              </div>
            </div>
            <div className="px-2.5 py-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-hairline)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('skippedLabel')}</div>
              <div className="mt-0.5 text-sm font-mono tabular-nums font-semibold text-amber-400">
                {result.skipped}
              </div>
            </div>
            <div className="px-2.5 py-2 rounded-md bg-[var(--bg-elevated)] border border-[var(--border-hairline)]">
              <div className="text-[11px] text-[var(--text-muted)]">{t('failedLabel')}</div>
              <div className="mt-0.5 text-sm font-mono tabular-nums font-semibold text-red-400">
                {result.failed}
              </div>
            </div>
          </div>

          {/* Detected Categories & Tags */}
          {((result.categories && result.categories.length > 0) ||
            (result.tags && result.tags.length > 0)) && (
            <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]">
              {result.categories && result.categories.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">{t('categories')}:</span>
                  {result.categories.map((cat) => (
                    <span
                      key={cat}
                      className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)]"
                    >
                      {cat}
                    </span>
                  ))}
                </div>
              )}
              {result.tags && result.tags.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">{t('tags')}:</span>
                  {result.tags.map((tag) => (
                    <span
                      key={tag}
                      dir="ltr"
                      className="px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--text-secondary)]"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Records Preview List */}
          {result.previewRecords && result.previewRecords.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-[var(--border-hairline)]">
              <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                {t('importPreviewTitle')} ({result.previewRecords.length})
              </div>
              <div className="max-h-40 overflow-y-auto divide-y divide-[var(--border-hairline)] rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
                {result.previewRecords.map((rec, idx) => (
                  <div key={idx} className="px-2.5 py-2 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs text-[var(--text-primary)] line-clamp-2 break-words">
                        {rec.message}
                      </p>
                      {rec.pinned && (
                        <Pin className="w-3 h-3 text-[var(--accent)] shrink-0 mt-0.5" />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                        {rec.category}
                      </span>
                      {rec.tags.map((tg) => (
                        <span key={tg} dir="ltr" className="font-mono">
                          #{tg}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Errors List */}
          {result.errors.length > 0 && (
            <div className="pt-2 border-t border-[var(--border-hairline)] space-y-1">
              <div className="text-[11px] font-medium text-red-400">
                {t('importErrorsTitle')} ({result.errors.length})
              </div>
              <div className="text-[11px] text-red-300/90 max-h-24 overflow-y-auto space-y-1">
                {result.errors.map((errItem, i) => (
                  <div key={i}>{errItem}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface ImportModalProps {
  lang: Language;
  initialFormat: 'json' | 'csv';
  onClose: () => void;
  onImport: (format: 'json' | 'csv', input: { file?: File; content?: string }) => Promise<ImportResult>;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  lang,
  initialFormat,
  onClose,
  onImport,
}) => {
  const t = getTranslator(lang);

  return (
    <ModalShell
      title={t('importLogs')}
      closeLabel={t('closeModal')}
      onClose={onClose}
      maxWidth="max-w-lg"
    >
      <ImportPanel
        lang={lang}
        initialFormat={initialFormat}
        onImport={onImport}
        renderAction={(triggerUpload, importing) => (
          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)]"
            >
              {t('close')}
            </button>
            <button
              type="button"
              disabled={importing}
              onClick={triggerUpload}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>{importing ? t('importing') : t('importData')}</span>
            </button>
          </div>
        )}
      />
    </ModalShell>
  );
};

/* ---------------- Workspace Settings, Language & Webhook / API Tokens Modal ---------------- */
interface AccountModalProps {
  lang: Language;
  onChangeLang: (lang: Language) => void;
  username: string;
  email?: string | null;
  hasPassword?: boolean;
  theme: ThemeId;
  onChangeTheme: (theme: ThemeId) => void;
  onChangeUsername: (newUsername: string) => Promise<void>;
  onChangePassword: (currentPass: string, newPass: string) => Promise<void>;
  onSetPassword: (newPass: string) => Promise<void>;
  categories: Category[];
  tags: Tag[];
  hasActiveFilters: boolean;
  exportCount?: number;
  onOpenNewCategory: () => void;
  onEditCategory: (cat: Category) => void;
  onDeleteCategory: (cat: Category) => void;
  onOpenNewTag: () => void;
  onEditTag: (tag: Tag) => void;
  onDeleteTag: (tag: Tag) => void;
  onImport: (format: 'json' | 'csv', input: { file?: File; content?: string }) => Promise<ImportResult>;
  onExport: (format: 'json' | 'csv') => Promise<void>;
  onWebhookSent: () => Promise<void> | void;
  onNotify: (message: string, kind?: 'ok' | 'error' | 'info') => void;
  supabaseSql?: string;
  provider?: CloudProviderId;
  closeOnEscape?: boolean;
  onClose: () => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  lang,
  onChangeLang,
  username,
  email,
  hasPassword = true,
  theme,
  onChangeTheme,
  onChangeUsername,
  onChangePassword,
  onSetPassword,
  categories,
  tags,
  hasActiveFilters,
  exportCount,
  onOpenNewCategory,
  onEditCategory,
  onDeleteCategory,
  onOpenNewTag,
  onEditTag,
  onDeleteTag,
  onImport,
  onExport,
  onWebhookSent,
  onNotify,
  supabaseSql,
  provider,
  closeOnEscape = true,
  onClose,
}) => {
  const t = getTranslator(lang);
  const activeProvider: CloudProviderId = provider ?? getActiveCloudProvider();
  const [activeTab, setActiveTab] = useState<'general' | 'taxonomy' | 'data' | 'webhooks'>('general');
  const [exportingFormat, setExportingFormat] = useState<'json' | 'csv' | null>(null);
  const [exportedFeedback, setExportedFeedback] = useState<'json' | 'csv' | null>(null);

  // Username form state
  const [newUsernameInput, setNewUsernameInput] = useState(username);
  const [savingUsername, setSavingUsername] = useState(false);
  const [usernameMsg, setUsernameMsg] = useState('');
  const [usernameErr, setUsernameErr] = useState('');

  useEffect(() => {
    setNewUsernameInput(username);
  }, [username]);

  // Password form state
  const [currentPass, setCurrentPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmPass, setConfirmPass] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [copiedSql, setCopiedSql] = useState(false);

  // API Tokens & Webhook state
  const [tokens, setTokens] = useState<ApiTokenRecord[]>([]);
  const [loadingTokens, setLoadingTokens] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [creatingToken, setCreatingToken] = useState(false);
  const [newlyCreatedToken, setNewlyCreatedToken] = useState<CreatedApiToken | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [testWebhookToken, setTestWebhookToken] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [webhookError, setWebhookError] = useState('');

  useEffect(() => {
    if (activeTab !== 'webhooks') return;
    setLoadingTokens(true);
    listApiTokens()
      .then(setTokens)
      .catch((error) => {
        setWebhookError(error instanceof Error ? error.message : 'Failed to load tokens');
      })
      .finally(() => setLoadingTokens(false));
  }, [activeTab]);

  const handleUsernameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsernameMsg('');
    setUsernameErr('');
    const cleaned = newUsernameInput.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(cleaned)) {
      setUsernameErr(t('usernameInvalid'));
      return;
    }
    setSavingUsername(true);
    try {
      await onChangeUsername(cleaned);
      setNewUsernameInput(cleaned);
      setUsernameMsg(t('usernameUpdated'));
    } catch (error) {
      setUsernameErr(error instanceof Error ? error.message : 'Update failed');
    } finally {
      setSavingUsername(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    setErr('');
    if (newPass.length < MIN_PASSWORD_LENGTH) {
      setErr(t('passwordMinLength'));
      return;
    }
    if (newPass.length > MAX_PASSWORD_LENGTH) {
      setErr(t('passwordMaxLength'));
      return;
    }
    if (newPass !== confirmPass) {
      setErr(t('passwordMismatch'));
      return;
    }
    setSaving(true);
    try {
      if (hasPassword) {
        await onChangePassword(currentPass, newPass);
        setMsg(t('passwordUpdated'));
      } else {
        await onSetPassword(newPass);
        setMsg(t('passwordSetSuccess'));
      }
      setCurrentPass('');
      setNewPass('');
      setConfirmPass('');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setWebhookError('');
    if (!tokenName.trim()) {
      setWebhookError(t('tokenNameRequired'));
      return;
    }
    setCreatingToken(true);
    try {
      const created = await createApiToken(tokenName.trim());
      setNewlyCreatedToken(created);
      setTestWebhookToken(created.raw_token);
      setTokenName('');
      setTokens((prev) => [
        {
          id: created.id,
          name: created.name,
          token_prefix: created.token_prefix,
          last_used_at: created.last_used_at,
          created_at: created.created_at,
        },
        ...prev,
      ]);
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : 'Failed to create token');
    } finally {
      setCreatingToken(false);
    }
  };

  const handleRevokeToken = async (id: string) => {
    setWebhookError('');
    try {
      await deleteApiToken(id);
      setTokens((prev) => prev.filter((item) => item.id !== id));
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : 'Failed to revoke token');
    }
  };

  const cfg = getLoadedConfig();
  const activeProfile = getProviderProfile(cfg, activeProvider);
  const defaultBaseUrl =
    activeProvider === 'arianet'
      ? 'https://<project-ref>.baas.arianet.app'
      : 'https://YOUR_PROJECT.supabase.co';
  const defaultAnonKey =
    activeProvider === 'arianet'
      ? 'YOUR_ARIANET_ANON_KEY'
      : 'YOUR_SUPABASE_PUBLISHABLE_KEY';
  const baseProviderUrl = activeProfile.url ? activeProfile.url.replace(/\/+$/, '') : defaultBaseUrl;
  const pubKey = activeProfile.anonKey || defaultAnonKey;
  const originUrl = typeof window !== 'undefined' ? window.location.origin : 'https://your-app.example.com';
  const sampleTokenForCurl = newlyCreatedToken?.raw_token || 'lbk_YOUR_API_TOKEN';
  const curlSnippet = cfg.bffEnabled
    ? `curl -X POST "${originUrl}/api/webhook" \\
  -H "Authorization: Bearer ${sampleTokenForCurl}" \\
  -H "X-Cloud-Provider: ${activeProvider}" \\
  -H "Content-Type: application/json" \\
  -d '{"message":"Deploy completed on node-1","category":"Deployment","tags":["prod","webhook"],"pinned":false}'`
    : `curl -X POST "${buildRpcEndpoint(baseProviderUrl, 'lb_ingest_webhook')}" \\
  -H "apikey: ${pubKey}" \\
  -H "Authorization: Bearer ${pubKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"p_raw_token":"${sampleTokenForCurl}","p_message":"Deploy completed on node-1","p_category":"Deployment","p_tags":["prod","webhook"],"p_pinned":false}'`;

  const handleSendTestWebhook = async () => {
    setWebhookError('');
    const raw = testWebhookToken.trim();
    if (!raw) {
      setWebhookError(t('generateFirstTokenHint'));
      return;
    }
    setSendingTest(true);
    try {
      await sendWebhookLog(raw, {
        message: t('testWebhookMsg'),
        category: 'Webhook',
        tags: ['webhook', 'test'],
        pinned: false,
      });
      await onWebhookSent();
      const updatedTokens = await listApiTokens();
      setTokens(updatedTokens);
      onNotify(t('testWebhookSent'), 'ok');
    } catch (error) {
      setWebhookError(error instanceof Error ? error.message : 'Webhook test failed');
    } finally {
      setSendingTest(false);
    }
  };

  const handleExportClick = async (format: 'json' | 'csv') => {
    setExportingFormat(format);
    try {
      await onExport(format);
      setExportedFeedback(format);
      setTimeout(() => {
        setExportedFeedback((prev) => (prev === format ? null : prev));
      }, 2000);
    } finally {
      setExportingFormat(null);
    }
  };

  return (
    <ModalShell
      title={t('settingsTitle')}
      closeLabel={t('closeModal')}
      onClose={onClose}
      maxWidth="max-w-[700px]"
      closeOnEscape={closeOnEscape}
    >
      <div className="space-y-5">
        {/* Settings segmented tabs matching reference HTML */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-0.5 p-[3px] rounded-[9px] bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
          <button
            type="button"
            onClick={() => setActiveTab('general')}
            className={`py-[7px] px-2 rounded-[7px] text-[0.82rem] font-semibold transition-colors truncate ${
              activeTab === 'general'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-hairline)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
            }`}
          >
            {t('tabGeneral')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('taxonomy')}
            className={`py-[7px] px-2 rounded-[7px] text-[0.82rem] font-semibold transition-colors truncate ${
              activeTab === 'taxonomy'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-hairline)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
            }`}
          >
            {t('tabTaxonomy')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('data')}
            className={`py-[7px] px-2 rounded-[7px] text-[0.82rem] font-semibold transition-colors truncate ${
              activeTab === 'data'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-hairline)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
            }`}
          >
            {t('tabImportExport')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('webhooks')}
            className={`py-[7px] px-2 rounded-[7px] text-[0.82rem] font-semibold transition-colors truncate ${
              activeTab === 'webhooks'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-hairline)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-transparent'
            }`}
          >
            {t('tabWebhooks')}
          </button>
        </div>

        {activeTab === 'general' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-4 p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs">
              <div className="min-w-0">
                <div className="text-[var(--text-muted)]">{t('signedInAs')}</div>
                <div className="mt-0.5 text-sm font-medium text-[var(--text-primary)] truncate">{username}</div>
                {email && (
                  <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] truncate" dir="ltr">
                    {email}
                  </div>
                )}
              </div>
              <div className="text-end shrink-0">
                <div className="text-[var(--text-muted)]">{t('storageLabel')}</div>
                <div className="mt-0.5 font-mono text-[var(--text-primary)]">
                  {t(getProviderStorageLabelKey(activeProvider))}
                </div>
                {!hasPassword && (
                  <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                    {t('googleAccountLabel')}
                  </div>
                )}
              </div>
            </div>

            {/* Language switcher */}
            <div>
              <span className="block text-xs font-medium text-[var(--text-secondary)] mb-2">
                {t('languageLabel')}
              </span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onChangeLang('en')}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                    lang === 'en'
                      ? 'border-[var(--accent)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  English (LTR)
                </button>
                <button
                  type="button"
                  onClick={() => onChangeLang('fa')}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                    lang === 'fa'
                      ? 'border-[var(--accent)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  فارسی (RTL)
                </button>
              </div>
            </div>

            {/* Theme (all 6 themes from reference HTML) */}
            <div>
              <span className="block text-[0.8rem] font-medium text-[var(--text-secondary)] mb-2">
                {t('appearanceTheme')}
              </span>
              <div className="grid grid-cols-3 gap-[10px]">
                {(
                  [
                    { id: 'dark', label: t('themeGraphite'), preview: '#0f1014' },
                    { id: 'midnight', label: t('themeMidnight'), preview: '#0b1120' },
                    { id: 'forest', label: t('themeForest'), preview: '#0b1411' },
                    { id: 'royal', label: t('themeRoyal'), preview: '#130e20' },
                    { id: 'warm', label: t('themeWarm'), preview: '#16110e' },
                    { id: 'light', label: t('themeLight'), preview: '#f4f4f6' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onChangeTheme(item.id)}
                    className={`p-[10px] rounded-[10px] border text-start transition-colors ${
                      theme === item.id
                        ? 'border-[var(--accent)] text-[var(--text-primary)] bg-[var(--bg-canvas)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <div
                      className="w-full h-[22px] rounded-[6px] border border-[var(--border-strong)] mb-2"
                      style={{ backgroundColor: item.preview }}
                    />
                    <div className="text-[0.8rem] font-medium">{item.label}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Change Username */}
            <form onSubmit={handleUsernameSubmit} className="space-y-3 pt-4 border-t border-[var(--border-hairline)]">
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">{t('changeUsername')}</h3>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="flex-1">
                  <label htmlFor="cu-new" className="sr-only">
                    {t('newUsername')}
                  </label>
                  <input
                    id="cu-new"
                    type="text"
                    dir="ltr"
                    autoComplete="username"
                    maxLength={64}
                    value={newUsernameInput}
                    onChange={(e) => setNewUsernameInput(e.target.value)}
                    placeholder={t('newUsername')}
                    required
                    className="w-full px-3 py-1.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingUsername || newUsernameInput.trim().toLowerCase() === username.toLowerCase()}
                  className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50 shrink-0"
                >
                  {savingUsername ? t('updating') : t('updateUsername')}
                </button>
              </div>
              {usernameErr && <div className="text-xs text-red-400">{usernameErr}</div>}
              {usernameMsg && <div className="text-xs text-emerald-400">{usernameMsg}</div>}
            </form>

            {/* Set or Change Password */}
            <form onSubmit={handlePasswordSubmit} className="space-y-3 pt-4 border-t border-[var(--border-hairline)]">
              <div>
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  {hasPassword ? t('changePassword') : t('setPassword')}
                </h3>
                {!hasPassword && (
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    {t('setPasswordDesc')}
                  </p>
                )}
              </div>
              {hasPassword && (
                <div>
                  <label htmlFor="cp-cur" className="block text-xs text-[var(--text-secondary)] mb-1">
                    {t('currentPassword')}
                  </label>
                  <input
                    id="cp-cur"
                    type="password"
                    dir="ltr"
                    maxLength={MAX_PASSWORD_LENGTH}
                    value={currentPass}
                    onChange={(e) => setCurrentPass(e.target.value)}
                    required
                    className="w-full px-3 py-1.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cp-new" className="block text-xs text-[var(--text-secondary)] mb-1">
                    {t('newPassword')}
                  </label>
                  <input
                    id="cp-new"
                    type="password"
                    dir="ltr"
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={MAX_PASSWORD_LENGTH}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    required
                    className="w-full px-3 py-1.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                </div>
                <div>
                  <label htmlFor="cp-conf" className="block text-xs text-[var(--text-secondary)] mb-1">
                    {t('confirmPassword')}
                  </label>
                  <input
                    id="cp-conf"
                    type="password"
                    dir="ltr"
                    minLength={MIN_PASSWORD_LENGTH}
                    maxLength={MAX_PASSWORD_LENGTH}
                    value={confirmPass}
                    onChange={(e) => setConfirmPass(e.target.value)}
                    required
                    className="w-full px-3 py-1.5 text-sm rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                </div>
              </div>
              {err && <div className="text-xs text-red-400">{err}</div>}
              {msg && <div className="text-xs text-emerald-400">{msg}</div>}
              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
              >
                {saving ? t('updating') : hasPassword ? t('updatePassword') : t('savePassword')}
              </button>
            </form>

            {supabaseSql && (
              <div className="pt-4 border-t border-[var(--border-hairline)] space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    {t(getProviderSchemaHintKeys(activeProvider).title)}
                  </h3>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(supabaseSql);
                      setCopiedSql(true);
                      setTimeout(() => setCopiedSql(false), 2000);
                    }}
                    className="text-xs text-[var(--accent)] hover:underline"
                  >
                    {copiedSql ? t('copied') : t('copySqlSchema')}
                  </button>
                </div>
                <pre dir="ltr" className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[11px] font-mono max-h-40 overflow-auto">
                  {supabaseSql}
                </pre>
              </div>
            )}
          </div>
        )}

        {activeTab === 'taxonomy' && (
          <div className="space-y-6">
            {/* Categories Management */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    {t('categories')}{' '}
                    <span className="font-mono text-[var(--text-muted)] font-normal">
                      ({categories.length})
                    </span>
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t('manageCategoriesDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={onOpenNewCategory}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('addCategory')}</span>
                </button>
              </div>

              {categories.length === 0 ? (
                <div className="p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
                  {t('noCategoriesYet')}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden">
                  {categories.map((cat) => (
                    <div key={cat.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: safeHexColor(cat.color) }}
                        />
                        <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {cat.name}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          {cat.log_count ?? 0} {t('logsWord')}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditCategory(cat)}
                          aria-label={`${t('edit')}: ${cat.name}`}
                          className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteCategory(cat)}
                          aria-label={`${t('delete')}: ${cat.name}`}
                          className="p-1.5 rounded text-red-400 hover:bg-red-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Tags Management */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    {t('tags')}{' '}
                    <span className="font-mono text-[var(--text-muted)] font-normal">
                      ({tags.length})
                    </span>
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t('manageTagsDesc')}</p>
                </div>
                <button
                  type="button"
                  onClick={onOpenNewTag}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('addTag')}</span>
                </button>
              </div>

              {tags.length === 0 ? (
                <div className="p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
                  {t('noTagsYet')}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden">
                  {tags.map((tg) => (
                    <div key={tg.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span dir="ltr" className="text-xs font-mono text-[var(--text-primary)] truncate">
                          <span style={{ color: safeHexColor(tg.color) }}>#</span>
                          {tg.name}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          {tg.usage_count ?? 0} {t('logsWord')}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onEditTag(tg)}
                          aria-label={`${t('edit')}: ${tg.name}`}
                          className="p-1.5 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteTag(tg)}
                          aria-label={`${t('delete')}: ${tg.name}`}
                          className="p-1.5 rounded text-red-400 hover:bg-red-500/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'data' && (
          <div className="space-y-6">
            {/* Export */}
            <div className="p-4 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-3">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">{t('exportDataTitle')}</h3>
                  {typeof exportCount === 'number' && (
                    <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                      {t('exportCountPrefix')} {exportCount}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t('exportDataDesc')}</p>
                {hasActiveFilters && (
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]">{t('exportFilteredNote')}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => handleExportClick('json')}
                  className={`inline-grid items-center px-3.5 py-2 text-xs font-medium rounded-lg border bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-50 ${
                    exportedFeedback === 'json'
                      ? 'border-emerald-500/40 text-emerald-400 animate-copy-pop'
                      : 'border-[var(--border-strong)]'
                  }`}
                >
                  <span
                    aria-hidden={exportedFeedback === 'json'}
                    className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                      exportedFeedback === 'json' ? 'invisible' : ''
                    }`}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{exportingFormat === 'json' ? t('pleaseWait') : t('exportJson')}</span>
                  </span>
                  <span
                    aria-hidden={exportedFeedback !== 'json'}
                    className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap text-emerald-400 ${
                      exportedFeedback === 'json' ? '' : 'invisible'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('exportedLabel')}</span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => handleExportClick('csv')}
                  className={`inline-grid items-center px-3.5 py-2 text-xs font-medium rounded-lg border bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-50 ${
                    exportedFeedback === 'csv'
                      ? 'border-emerald-500/40 text-emerald-400 animate-copy-pop'
                      : 'border-[var(--border-strong)]'
                  }`}
                >
                  <span
                    aria-hidden={exportedFeedback === 'csv'}
                    className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                      exportedFeedback === 'csv' ? 'invisible' : ''
                    }`}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{exportingFormat === 'csv' ? t('pleaseWait') : t('exportCsv')}</span>
                  </span>
                  <span
                    aria-hidden={exportedFeedback !== 'csv'}
                    className={`col-start-1 row-start-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap text-emerald-400 ${
                      exportedFeedback === 'csv' ? '' : 'invisible'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t('exportedLabel')}</span>
                  </span>
                </button>
              </div>
            </div>

            {/* Import */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-3">
              <div>
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">{t('importLogs')}</h3>
                <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{t('importDataDesc')}</p>
              </div>
              <ImportPanel lang={lang} initialFormat="json" onImport={onImport} />
            </div>
          </div>
        )}

        {activeTab === 'webhooks' && (
          <div className="space-y-5">
            <div>
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">{t('apiTokensTitle')}</h3>
              <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">{t('apiTokensDesc')}</p>
            </div>

            {/* Create new token */}
            <form onSubmit={handleCreateToken} className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                maxLength={64}
                value={tokenName}
                onChange={(e) => setTokenName(e.target.value)}
                placeholder={t('tokenNamePlaceholder')}
                aria-label={t('tokenNamePlaceholder')}
                className="flex-1 px-3 py-2 text-xs rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="submit"
                disabled={creatingToken}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] disabled:opacity-50 whitespace-nowrap"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span>{creatingToken ? t('generating') : t('generateToken')}</span>
              </button>
            </form>

            {/* One-time raw token banner */}
            {newlyCreatedToken && (
              <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                <div className="text-xs font-medium text-emerald-400">{t('tokenCreatedNotice')}</div>
                <div className="flex items-center gap-2">
                  <code
                    dir="ltr"
                    className="flex-1 px-2.5 py-1.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-mono text-[var(--text-primary)] truncate"
                  >
                    {newlyCreatedToken.raw_token}
                  </code>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(newlyCreatedToken.raw_token);
                      setCopiedToken(true);
                      setTimeout(() => setCopiedToken(false), 2000);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-xs font-medium hover:bg-[var(--bg-hover)] whitespace-nowrap"
                  >
                    {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedToken ? t('copied') : t('copyToken')}</span>
                  </button>
                </div>
              </div>
            )}

            {webhookError && (
              <div className="px-3 py-2 rounded-lg text-xs bg-red-500/10 border border-red-500/30 text-red-400">
                {webhookError}
              </div>
            )}

            {/* Active tokens list */}
            <div>
              <div className="text-xs font-medium text-[var(--text-secondary)] mb-2">{t('activeTokens')}</div>
              {loadingTokens ? (
                <div className="p-3 text-xs text-[var(--text-muted)]">{t('pleaseWait')}</div>
              ) : tokens.length === 0 ? (
                <div className="p-3.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
                  {t('noTokensYet')}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden">
                  {tokens.map((tok) => (
                    <div key={tok.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                            {tok.name}
                          </span>
                          <code dir="ltr" className="text-[11px] font-mono text-[var(--text-muted)]">
                            {tok.token_prefix}…
                          </code>
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)] font-mono">
                          {t('createdAt')}: {formatRelativeTime(tok.created_at)} · {t('lastUsed')}:{' '}
                          {tok.last_used_at ? formatRelativeTime(tok.last_used_at) : t('neverUsed')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRevokeToken(tok.id)}
                        className="px-2.5 py-1 text-[11px] font-medium rounded border border-red-500/30 text-red-400 hover:bg-red-500/10 whitespace-nowrap"
                      >
                        {t('revoke')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Webhook cURL example & Test Send */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">{t('webhookExample')}</span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(curlSnippet);
                    setCopiedCurl(true);
                    setTimeout(() => setCopiedCurl(false), 2000);
                  }}
                  className="inline-flex items-center gap-1 text-xs text-[var(--accent)] hover:underline"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedCurl ? t('copied') : t('copyText')}</span>
                </button>
              </div>
              <pre
                dir="ltr"
                className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[11px] font-mono text-[var(--text-secondary)] overflow-x-auto leading-relaxed"
              >
                {curlSnippet}
              </pre>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  dir="ltr"
                  value={testWebhookToken}
                  onChange={(e) => setTestWebhookToken(e.target.value)}
                  placeholder={t('webhookTokenInputPlaceholder')}
                  aria-label="Webhook API token"
                  className="flex-1 px-3 py-2 text-xs font-mono rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  disabled={sendingTest}
                  onClick={handleSendTestWebhook}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{sendingTest ? t('sendingTest') : t('sendTestWebhook')}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
};

/* ---------------- Keyboard Shortcuts Modal ---------------- */
interface KeyboardShortcutsModalProps {
  lang: Language;
  onClose: () => void;
}

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({ lang, onClose }) => {
  const t = getTranslator(lang);

  const groups: Array<{
    title: string;
    items: Array<{ keys: string[]; label: string }>;
  }> = [
    {
      title: t('shortcutsGroupNavigation'),
      items: [
        { keys: ['/', 'Ctrl+K'], label: t('shortcutSearch') },
        { keys: ['J / ↓', 'K / ↑'], label: t('shortcutMoveRow') },
        { keys: ['[', ']'], label: t('shortcutChangePage') },
        { keys: ['1', '2'], label: t('shortcutSwitchViews') },
      ],
    },
    {
      title: t('shortcutsGroupLogs'),
      items: [
        { keys: ['Enter'], label: t('shortcutOpenLog') },
        { keys: ['E'], label: t('shortcutEditLog') },
        { keys: ['P'], label: t('shortcutPinLog') },
        { keys: ['X'], label: t('shortcutSelectLog') },
        { keys: ['C'], label: t('shortcutCopyLog') },
        { keys: ['Delete'], label: t('shortcutDeleteLog') },
      ],
    },
    {
      title: t('shortcutsGroupWorkspace'),
      items: [
        { keys: ['N'], label: t('shortcutNewLog') },
        { keys: ['Ctrl+↵'], label: t('shortcutSaveModal') },
        { keys: ['F'], label: t('shortcutTogglePinned') },
        { keys: ['R'], label: t('shortcutRefresh') },
        { keys: ['Esc'], label: t('shortcutEscape') },
        { keys: ['?'], label: t('shortcutHelp') },
      ],
    },
  ];

  return (
    <ModalShell
      title={t('keyboardShortcuts')}
      closeLabel={t('closeModal')}
      onClose={onClose}
      maxWidth="max-w-lg"
    >
      <div className="space-y-5">
        {groups.map((group) => (
          <div key={group.title} className="space-y-2">
            <h3 className="text-xs font-medium text-[var(--text-muted)]">{group.title}</h3>
            <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-hairline)]">
              {group.items.map((item) => (
                <div key={item.label} className="flex items-center justify-between gap-4 px-3 py-2 text-xs">
                  <span className="text-[var(--text-primary)]">{item.label}</span>
                  <div dir="ltr" className="flex items-center gap-1 shrink-0">
                    {item.keys.map((k, idx) => (
                      <React.Fragment key={k}>
                        {idx > 0 && <span className="text-[var(--text-muted)] text-[10px]">/</span>}
                        <kbd className="kbd-cap">{k}</kbd>
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </ModalShell>
  );
};

