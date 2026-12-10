'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChatCircleDots, ThumbsDown, ThumbsUp, X } from '@phosphor-icons/react';

export interface AssistantAction {
  label: string;
  href?: string | null;
  kind: 'navigate' | 'external' | 'handoff' | 'contact';
  disabled?: boolean;
  disabled_reason?: string | null;
}

export interface AssistantStructuredResponse {
  answer: string;
  steps?: string[];
  actions?: AssistantAction[];
  follow_ups?: string[];
  workflow?: { id: string; step_index: number; step_total: number };
  /** Server-side message id (used to wire feedback to the persisted row). */
  messageId?: string;
}

/** Only allow same-origin paths and http(s)/mailto links from LLM output. */
export function safeActionHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^mailto:/i.test(trimmed)) return trimmed;
  return null;
}

export interface ChatShellLabels {
  open: string;
  close: string;
  placeholder: string;
  send: string;
  typing: string;
  error: string;
  retry: string;
  aiDisclosure: string;
  thumbsUp?: string;
  thumbsDown?: string;
}

interface ChatShellProps {
  labels: ChatShellLabels;
  suggestions?: string[];
  onOpen?: () => void;
  onSend: (message: string) => Promise<AssistantStructuredResponse>;
  onActionClick?: (action: AssistantAction) => void;
  onRetry?: () => void;
  onFeedback?: (rating: 1 | -1, messageKey: string) => void;
  showFeedback?: boolean;
  proactiveNudge?: string | null;
  className?: string;
  /**
   * Render the closed launcher as a 48px icon on phones instead of the text
   * pill. Inside the dashboard the pill sits over the last row of every form
   * (save buttons, edit pencils); the icon covers a quarter of that area.
   */
  compactLauncherOnMobile?: boolean;
  /** Keep the closed launcher off phones entirely (desktop unaffected). */
  hideLauncherOnMobile?: boolean;
}

interface Turn {
  key: string;
  who: 'user' | 'assistant';
  text: string;
  response?: AssistantStructuredResponse;
  error?: boolean;
}

export function ChatShell({
  labels,
  suggestions = [],
  onOpen,
  onSend,
  onActionClick,
  onRetry,
  onFeedback,
  showFeedback = false,
  proactiveNudge,
  className,
  compactLauncherOnMobile = false,
  hideLauncherOnMobile = false,
}: ChatShellProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (open) onOpen?.();
  }, [open, onOpen]);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: reducedMotion ? 'auto' : 'smooth',
    });
  }, [turns, loading, reducedMotion]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const submit = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;
      setInput('');
      setLastFailedMessage(null);
      const userKey = `u-${Date.now()}`;
      setTurns((t) => [...t, { key: userKey, who: 'user', text: trimmed }]);
      setLoading(true);
      try {
        const response = await onSend(trimmed);
        setTurns((t) => [
          ...t,
          { key: `a-${Date.now()}`, who: 'assistant', text: response.answer, response },
        ]);
      } catch {
        setLastFailedMessage(trimmed);
        setTurns((t) => [
          ...t,
          { key: `e-${Date.now()}`, who: 'assistant', text: labels.error, error: true },
        ]);
      } finally {
        setLoading(false);
        inputRef.current?.focus();
      }
    },
    [loading, onSend, labels.error],
  );

  const handleRetry = () => {
    if (!lastFailedMessage) return;
    onRetry?.();
    void submit(lastFailedMessage);
  };

  const panel = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className={
        'fixed z-50 flex flex-col border border-white/[0.08] bg-surface shadow-2xl shadow-black/50 ' +
        'inset-x-0 bottom-0 top-12 rounded-t-2xl sm:inset-auto sm:bottom-24 sm:right-6 sm:top-auto ' +
        'sm:h-[min(32rem,70vh)] sm:w-[min(24rem,calc(100vw-3rem))] sm:rounded-2xl'
      }
    >
      <header className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
        <div>
          <p id={titleId} className="text-sm font-medium text-neutral-100">
            {labels.open}
          </p>
          <p className="text-xs text-neutral-500">{labels.aiDisclosure}</p>
        </div>
        <button
          type="button"
          aria-label={labels.close}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100"
          onClick={() => setOpen(false)}
        >
          <X size={16} weight="bold" aria-hidden="true" />
        </button>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3">
        {proactiveNudge && turns.length === 0 && (
          <p className="mb-3 rounded-xl border border-sand-300/20 bg-sand-300/[0.06] px-3 py-2 text-xs text-sand-100">
            {proactiveNudge}
          </p>
        )}
        {turns.map((turn) => (
          <div key={turn.key} className={`mb-3 flex ${turn.who === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={
                'max-w-[90%] rounded-xl px-4 py-3 text-sm leading-relaxed ' +
                (turn.who === 'user'
                  ? 'rounded-br-md bg-sand-200 text-neutral-950'
                  : 'rounded-bl-md border border-white/[0.08] bg-surface-elevated text-neutral-100')
              }
            >
              <p>{turn.text}</p>
              {turn.response?.steps && turn.response.steps.length > 0 && (
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs text-neutral-300">
                  {turn.response.steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
              )}
              {turn.response?.actions && turn.response.actions.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {turn.response.actions.map((action) => (
                    <ActionButton
                      key={`${action.label}-${action.href ?? ''}`}
                      action={action}
                      onClick={onActionClick}
                    />
                  ))}
                </div>
              )}
              {showFeedback && turn.who === 'assistant' && !turn.error && onFeedback && (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-200"
                    aria-label={labels.thumbsUp}
                    onClick={() => onFeedback(1, turn.response?.messageId ?? turn.key)}
                  >
                    <ThumbsUp size={14} weight="regular" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-200"
                    aria-label={labels.thumbsDown}
                    onClick={() => onFeedback(-1, turn.response?.messageId ?? turn.key)}
                  >
                    <ThumbsDown size={14} weight="regular" aria-hidden="true" />
                  </button>
                </div>
              )}
              {turn.error && lastFailedMessage && (
                <button
                  type="button"
                  className="mt-2 text-xs font-medium text-sand-200 underline underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100"
                  onClick={handleRetry}
                >
                  {labels.retry}
                </button>
              )}
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex justify-start" role="status" aria-label={labels.typing}>
            <div className="rounded-xl rounded-bl-md border border-white/[0.08] bg-surface-elevated px-4 py-3 text-xs text-neutral-400">
              {labels.typing}
            </div>
          </div>
        )}
      </div>

      {suggestions.length > 0 && turns.length === 0 && (
        <div className="flex flex-wrap gap-2 px-4 pb-2">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              className="rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-xs text-neutral-300 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:bg-surface-hover hover:text-neutral-100"
              onClick={() => void submit(s)}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <form
        className="border-t border-white/[0.08] p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(input);
        }}
      >
        <div className="flex gap-2">
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={labels.placeholder}
            className="max-h-24 flex-1 resize-none rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 outline-none transition-colors duration-150 ease-out focus:border-sand-300/60 focus:bg-surface-hover focus-visible:ring-2 focus-visible:ring-sand-300/40"
            disabled={loading}
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="shrink-0 rounded-lg bg-sand-200 px-4 py-2 text-xs font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 disabled:opacity-40"
          >
            {labels.send}
          </button>
        </div>
      </form>
    </div>
  );

  return (
    <div className={className}>
      {open && panel}
      <button
          type="button"
          aria-expanded={open}
          aria-haspopup="dialog"
          className={
            'fixed right-4 z-[55] items-center gap-2 rounded-full border border-white/10 bg-sand-200 ' +
            'bottom-[calc(76px+env(safe-area-inset-bottom))] lg:bottom-6 ' +
            (hideLauncherOnMobile && !open ? 'hidden lg:inline-flex ' : 'inline-flex ') +
            'text-sm font-medium text-neutral-950 shadow-lg transition-colors duration-150 ease-out hover:bg-sand-100 ' +
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas ' +
            'lg:right-6 lg:z-40 ' +
            (compactLauncherOnMobile && !open
              ? 'h-12 w-12 justify-center lg:h-auto lg:w-auto lg:px-4 lg:py-3'
              : 'px-4 py-3')
          }
          onClick={() => setOpen((v) => !v)}
        >
          {compactLauncherOnMobile && !open && (
            <ChatCircleDots size={22} weight="fill" aria-hidden="true" className="lg:hidden" />
          )}
          <span className={compactLauncherOnMobile && !open ? 'sr-only lg:not-sr-only' : undefined}>
            {open ? labels.close : labels.open}
          </span>
        </button>
    </div>
  );
}

function ActionButton({
  action,
  onClick,
}: {
  action: AssistantAction;
  onClick?: (action: AssistantAction) => void;
}) {
  const disabled = action.disabled === true;
  const title = disabled ? action.disabled_reason ?? undefined : undefined;
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      className={
        'rounded-lg border px-3 py-1 text-xs font-medium transition-colors duration-150 ease-out ' +
        (disabled
          ? 'cursor-not-allowed border-white/[0.08] text-neutral-500'
          : 'border-sand-300/30 text-sand-100 hover:bg-sand-300/10')
      }
      onClick={() => {
        if (disabled) return;
        onClick?.(action);
        const href = safeActionHref(action.href);
        if (!href) return;
        if (action.kind === 'navigate') {
          window.location.href = href;
        } else if (action.kind === 'external' || action.kind === 'contact') {
          window.open(href, '_blank', 'noopener,noreferrer');
        } else if (action.kind === 'handoff') {
          try {
            sessionStorage.setItem('reeltor:ops-strategy-handoff', href);
          } catch {
            /* ignore */
          }
          const target = safeActionHref(href.split('|')[0]);
          if (target) window.location.href = target;
        }
      }}
    >
      {action.label}
    </button>
  );
}

export function ChatShellProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
