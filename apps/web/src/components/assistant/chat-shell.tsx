'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChatCircleDots, X } from '@phosphor-icons/react';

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
        'fixed z-50 flex flex-col border border-white/[0.08] bg-[#141414] shadow-2xl ' +
        'inset-x-0 bottom-0 top-12 rounded-t-[1.75rem] sm:inset-auto sm:bottom-24 sm:right-6 sm:top-auto ' +
        'sm:h-[min(32rem,70vh)] sm:w-[min(24rem,calc(100vw-3rem))] sm:rounded-[1.75rem]'
      }
    >
      <header className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
        <div>
          <p id={titleId} className="text-sm font-medium text-neutral-100">
            {labels.open}
          </p>
          <p className="text-[11px] text-neutral-500">{labels.aiDisclosure}</p>
        </div>
        <button
          type="button"
          aria-label={labels.close}
          className="rounded-full p-2 text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100"
          onClick={() => setOpen(false)}
        >
          <X size={18} weight="bold" />
        </button>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3">
        {proactiveNudge && turns.length === 0 && (
          <p className="mb-3 rounded-xl border border-sand-300/20 bg-sand-300/[0.06] px-3 py-2 text-[12px] text-sand-100">
            {proactiveNudge}
          </p>
        )}
        {turns.map((turn) => (
          <div key={turn.key} className={`mb-3 flex ${turn.who === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={
                'max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed ' +
                (turn.who === 'user'
                  ? 'rounded-br-sm bg-sand-200 text-neutral-950'
                  : 'rounded-bl-sm border border-white/[0.06] bg-white/[0.04] text-neutral-100')
              }
            >
              <p>{turn.text}</p>
              {turn.response?.steps && turn.response.steps.length > 0 && (
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-[12px] text-neutral-300">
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
                    className="text-[11px] text-neutral-500 hover:text-neutral-300"
                    aria-label={labels.thumbsUp}
                    onClick={() => onFeedback(1, turn.response?.messageId ?? turn.key)}
                  >
                    👍
                  </button>
                  <button
                    type="button"
                    className="text-[11px] text-neutral-500 hover:text-neutral-300"
                    aria-label={labels.thumbsDown}
                    onClick={() => onFeedback(-1, turn.response?.messageId ?? turn.key)}
                  >
                    👎
                  </button>
                </div>
              )}
              {turn.error && lastFailedMessage && (
                <button
                  type="button"
                  className="mt-2 text-[12px] text-sand-200 underline"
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
            <div className="rounded-2xl rounded-bl-sm border border-white/[0.06] bg-white/[0.04] px-3.5 py-3 text-[12px] text-neutral-400">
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
              className="rounded-full border border-white/[0.08] px-3 py-1 text-[11px] text-neutral-300 hover:border-sand-300/30"
              onClick={() => void submit(s)}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <form
        className="border-t border-white/[0.06] p-3"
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
            className="max-h-24 flex-1 resize-none rounded-xl border border-white/[0.08] bg-black/20 px-3 py-2 text-[13px] text-neutral-100 outline-none focus:ring-2 focus:ring-sand-300/30"
            disabled={loading}
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="shrink-0 rounded-xl bg-sand-200 px-4 py-2 text-[12px] font-medium text-neutral-950 disabled:opacity-40"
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
            'fixed right-4 z-[55] items-center gap-2 rounded-full border border-white/[0.1] bg-sand-200 ' +
            'bottom-[calc(76px+env(safe-area-inset-bottom))] lg:bottom-6 ' +
            (hideLauncherOnMobile && !open ? 'hidden lg:inline-flex ' : 'inline-flex ') +
            'text-[13px] font-medium text-neutral-950 shadow-lg transition hover:bg-sand-100 ' +
            'focus:outline-none focus:ring-2 focus:ring-sand-300/40 focus:ring-offset-2 focus:ring-offset-canvas ' +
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
        'rounded-lg border px-2.5 py-1 text-[11px] ' +
        (disabled
          ? 'cursor-not-allowed border-white/[0.04] text-neutral-600'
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
