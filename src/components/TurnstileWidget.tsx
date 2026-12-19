import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { RefreshCw } from 'lucide-react';

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface TurnstileRenderOptions {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  size?: 'normal' | 'compact' | 'flexible';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
  'timeout-callback'?: () => void;
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Security verification is only available in the browser.'));
  }

  if (window.turnstile && typeof window.turnstile.render === 'function') {
    return Promise.resolve(window.turnstile);
  }

  if (turnstileScriptPromise) {
    return turnstileScriptPromise;
  }

  turnstileScriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_SRC}"]`
    );

    const handleLoad = () => {
      if (window.turnstile && typeof window.turnstile.render === 'function') {
        resolve(window.turnstile);
      } else {
        turnstileScriptPromise = null;
        reject(new Error('Security verification script loaded without initializing.'));
      }
    };

    const handleError = () => {
      turnstileScriptPromise = null;
      existing?.remove();
      reject(new Error('Failed to load security verification widget.'));
    };

    if (existing) {
      existing.addEventListener('load', handleLoad, { once: true });
      existing.addEventListener('error', handleError, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', handleLoad, { once: true });
    script.addEventListener('error', handleError, { once: true });
    document.head.appendChild(script);
  });

  return turnstileScriptPromise;
}

export interface TurnstileWidgetHandle {
  reset: () => void;
}

interface TurnstileWidgetProps {
  sitekey: string;
  theme: 'light' | 'dark';
  onTokenChange: (token: string | null) => void;
  onStatusError?: (message: string | null) => void;
}

export const TurnstileWidget = forwardRef<TurnstileWidgetHandle, TurnstileWidgetProps>(
  ({ sitekey, theme, onTokenChange, onStatusError }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const widgetIdRef = useRef<string | null>(null);
    const onTokenChangeRef = useRef(onTokenChange);
    const onStatusErrorRef = useRef(onStatusError);

    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);

    onTokenChangeRef.current = onTokenChange;
    onStatusErrorRef.current = onStatusError;

    const resetWidget = useCallback(() => {
      onTokenChangeRef.current(null);
      const id = widgetIdRef.current;
      if (id && window.turnstile && typeof window.turnstile.reset === 'function') {
        try {
          window.turnstile.reset(id);
        } catch {
          setAttempt((n) => n + 1);
        }
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        reset: resetWidget,
      }),
      [resetWidget]
    );

    useEffect(() => {
      let cancelled = false;
      onTokenChangeRef.current(null);
      setLoadError(null);
      setLoading(true);

      if (!sitekey) {
        setLoading(false);
        const msg = 'Security verification site key is not configured.';
        setLoadError(msg);
        onStatusErrorRef.current?.(msg);
        return;
      }

      loadTurnstileScript()
        .then((turnstile) => {
          if (cancelled || !containerRef.current) return;

          if (widgetIdRef.current) {
            try {
              turnstile.remove(widgetIdRef.current);
            } catch {
              // ignore cleanup errors
            }
            widgetIdRef.current = null;
          }

          containerRef.current.innerHTML = '';
          const id = turnstile.render(containerRef.current, {
            sitekey,
            theme,
            size: 'flexible',
            callback: (token: string) => {
              if (cancelled) return;
              onStatusErrorRef.current?.(null);
              onTokenChangeRef.current(token || null);
            },
            'expired-callback': () => {
              if (cancelled) return;
              onTokenChangeRef.current(null);
              onStatusErrorRef.current?.('Verification expired. Please complete the challenge again.');
              if (widgetIdRef.current && window.turnstile) {
                try {
                  window.turnstile.reset(widgetIdRef.current);
                } catch {
                  // ignore reset errors
                }
              }
            },
            'timeout-callback': () => {
              if (cancelled) return;
              onTokenChangeRef.current(null);
              onStatusErrorRef.current?.('Verification timed out. Please try again.');
              if (widgetIdRef.current && window.turnstile) {
                try {
                  window.turnstile.reset(widgetIdRef.current);
                } catch {
                  // ignore reset errors
                }
              }
            },
            'error-callback': () => {
              if (cancelled) return;
              onTokenChangeRef.current(null);
              onStatusErrorRef.current?.('Verification challenge encountered an error. Please retry.');
            },
          });

          widgetIdRef.current = id;
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          const msg =
            err instanceof Error
              ? err.message
              : 'Unable to load security verification widget.';
          setLoadError(msg);
          setLoading(false);
          onStatusErrorRef.current?.(msg);
        });

      return () => {
        cancelled = true;
        const id = widgetIdRef.current;
        widgetIdRef.current = null;
        if (id && window.turnstile && typeof window.turnstile.remove === 'function') {
          try {
            window.turnstile.remove(id);
          } catch {
            // ignore cleanup errors
          }
        }
      };
    }, [sitekey, theme, attempt]);

    if (loadError) {
      return (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-300 flex items-center justify-between gap-2">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/40 bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      );
    }

    return (
      <div className="w-full min-h-[65px] flex items-center justify-center relative">
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs text-[var(--text-muted)]">
            Loading verification…
          </div>
        )}
        <div ref={containerRef} className="w-full" />
      </div>
    );
  }
);

TurnstileWidget.displayName = 'TurnstileWidget';
