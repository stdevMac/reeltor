'use client';

// Docked "Ask about this property" bubble + panel. POSTs each turn to
// /api/listing-chat; degrades to a WhatsApp-capture card when the API says so.
// Turnstile note: the API enforces a challenge on EVERY turn, but Turnstile
// tokens are single-use, so a solve buys a short-lived HttpOnly credential
// cookie the browser replays on later turns. We mount the invisible
// TurnstileField inside the panel and send its token (reported via onToken) on
// the first POST of the session; afterwards the cookie carries. Sending is
// gated on the token actually existing — without the gate the first message
// raced the challenge and bounced off the server's 403. If the credential ever
// expires mid-conversation the server answers 403 and we re-arm the widget and
// ask the buyer to resend, rather than failing every subsequent message.

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatCircle, X } from '@phosphor-icons/react';
import { TurnstileField } from '@/components/turnstile-widget';
import { AltchaField } from '@/components/altcha-widget';
import { useInstanceConfig } from '@/components/instance-provider';
import { LinkedText } from '@/components/public/linked-text';
import { LISTING_MEDIA_BADGE } from '@/components/public/listing-chrome';
import { allowsOptionalTracking } from '@/lib/consent';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function listFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute('aria-hidden') === 'true') return false;
    // Skip honeypot / visually off-screen fields.
    if (el.tabIndex < 0) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
  });
}

interface ChatLabels {
  bubble: string;
  /** aria-label for the close (X) button — distinct from the bubble's open label. */
  close: string;
  greeting: string;
  placeholder: string;
  send: string;
  verifying: string;
  /**
   * Shown when Turnstile fails to load, errors, or times out without a token.
   * Send stays disabled until the buyer retries and a token arrives.
   */
  verificationFailed: string;
  /** Button label that resets the Turnstile widget after a verification failure. */
  verificationRetry: string;
  captureTitle: string;
  captureTitleNoWa?: string;
  captureBody: string;
  continueWa: string;
  error: string;
  typing: string;
  captureNamePlaceholder: string;
  capturePhonePlaceholder: string;
  capturePhonePlaceholderNoWa?: string;
  captureSubmit: string;
  captureSubmitNoWa?: string;
  captureInvalidPhone: string;
  captureKeepAsking: string;
  quickPrompts?: readonly string[];
  aiEnhancedBadge?: string;
  /**
   * Label for the quiet "messages left this session" indicator. A template with
   * a `{count}` placeholder (e.g. "{count} left"). Optional so a caller that
   * hasn't wired the i18n key yet still renders (the indicator falls back to a
   * bare number); when provided it gives the lone integer the context a buyer
   * needs so it doesn't read as a stray glitch.
   */
  remainingLabel?: string;
}

interface ListingChatProps {
  listingId: string;
  listingSlug: string;
  agentName: string;
  waUrl: string | null;
  turnstileSiteKey: string | null;
  // Turnstile UI language ('en' | 'es' | 'pt-br'), derived from the page locale
  // so the challenge matches what the buyer is reading (not their browser lang).
  turnstileLang?: string;
  // The page's app locale ('es-AR' | 'en' | 'pt-BR'). Sent on every turn so the
  // server can default the AI's reply language to what the buyer is reading when
  // a short/ambiguous message scores zero in the detector — otherwise it falls
  // back to English (a Spanish "como estás?" used to get an English reply).
  locale: string;
  // Demo-only: allow typing `/clear` (or `/reset`) to wipe the conversation and
  // start fresh — handy for resetting between live demo showings. A real agent's
  // /u and /p chats leave this off so a buyer's "/clear" is just a normal message.
  enableReset?: boolean;
  // Demo-only: on the /demo property the agent is "Realtor Demo" and no human
  // staffs the inbox, so capturing a name + WhatsApp number on the in-card form
  // would harvest a lead nobody acts on. With demo on, the capture card hides the
  // contact FORM and leads with "Keep asking here" (primary), keeping a single
  // "Continue on WhatsApp" CTA so the prospect can still see the hand-off. On
  // real listings (demo falsy) the form + current CTA order stay exactly as today.
  demo?: boolean;
  // Short public listing pages have their own fixed mobile price/CTA bar at the
  // bottom. Lift the chat launcher above it on mobile so the two conversion
  // controls do not sit on top of each other.
  avoidMobileBottomBar?: boolean;
  labels: ChatLabels;
}

interface OfferedSlot {
  index: number;
  startAt: string;
  label: string;
}

interface ChatMessage {
  id?: string;
  who: 'buyer' | 'ai' | 'agent';
  text: string;
  photos?: ChatPhoto[];
  audioUrl?: string;
  offeredSlots?: OfferedSlot[];
}

interface IncomingWebMessageDto {
  id?: string;
  direction?: string;
  bodyText?: string | null;
  media?: Record<string, unknown> | null;
  source?: string | null;
}

function resolveMediaFromDto(media: Record<string, unknown> | null | undefined): {
  photos: ChatPhoto[];
  audioUrl?: string;
} {
  if (!media || typeof media !== 'object') return { photos: [] };
  const rawUrl =
    typeof media.url === 'string' && media.url.trim()
      ? media.url.trim()
      : typeof media.r2Key === 'string' && media.r2Key.trim()
        ? `/api/media/${media.r2Key.trim().replace(/^\/+/, '')}`
        : typeof media.key === 'string' && media.key.trim()
          ? `/api/media/${media.key.trim().replace(/^\/+/, '')}`
          : null;
  if (!rawUrl) return { photos: [] };
  const kind = String(media.kind ?? media.type ?? '').toLowerCase();
  const mime = String(media.mimeType ?? media.contentType ?? '').toLowerCase();
  if (kind === 'audio' || kind === 'voice' || mime.startsWith('audio/')) {
    return { photos: [], audioUrl: rawUrl };
  }
  if (kind === 'image' || kind === 'photo' || mime.startsWith('image/')) {
    return {
      photos: [
        {
          url: rawUrl,
          alt: typeof media.caption === 'string' && media.caption.trim() ? media.caption.trim() : '',
        },
      ],
    };
  }
  return { photos: [] };
}

interface ChatPhoto {
  id?: string;
  url: string;
  alt: string;
  caption?: string | null;
  isAiEnhanced?: boolean;
}

interface ChatResponse {
  reply?: string;
  photos?: ChatPhoto[];
  capture?: boolean;
  /**
   * Why the capture card is being shown. 'escalated' = the AI handed this
   * question to the agent (the buyer may keep asking other things);
   * 'limit' = the AI is out of the picture for this session (cap/credits),
   * so re-enabling the composer would just bounce every turn.
   */
  captureReason?: 'escalated' | 'limit';
  captured?: boolean;
  remaining?: number;
  offeredSlots?: OfferedSlot[];
}

const TRACKING_WINDOW_MS = 60 * 60 * 1000; // 1h

function fireListingBeacon(
  listingId: string,
  kind: 'contact_open' | 'wa_click',
): void {
  if (!allowsOptionalTracking()) return;
  const storageKey = `reeltor:${kind}:${listingId}`;
  const now = Date.now();
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      const ts = Number.parseInt(raw, 10);
      if (Number.isFinite(ts) && now - ts <= TRACKING_WINDOW_MS) {
        return;
      }
    }
    window.localStorage.setItem(storageKey, String(now));
  } catch {
    // private mode / blocked storage — fall through to best-effort beacon.
  }
  const url = `/api/listings/${listingId}/track`;
  const body = JSON.stringify({ kind });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      navigator.sendBeacon(url, blob);
      return;
    }
  } catch {
    // fall through
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {});
}

function defaultQuickPrompts(locale: string): readonly string[] {
  if (locale.startsWith('es')) {
    return [
      '¿Sigue disponible esta propiedad?',
      '¿Cuánto paga de expensas o gastos?',
      '¿Puedo coordinar una visita?',
    ];
  }
  if (locale.startsWith('pt')) {
    return [
      'Este imóvel ainda está disponível?',
      'Qual é o valor de condomínio ou taxas?',
      'Posso agendar uma visita?',
    ];
  }
  return [
    'Is this property still available?',
    'Are there monthly fees or extra costs?',
    'Can I schedule a viewing?',
  ];
}

/**
 * Per-listing localStorage key so two different listings open in two tabs keep
 * independent sessions (the cap + capture state are server-keyed by sessionId).
 */
function sessionKey(listingId: string): string {
  return `reeltor-chat-${listingId}`;
}

/** `crypto.randomUUID` exists only in secure contexts; a self-host opened over
 *  plain http on a LAN address still has getRandomValues. The server accepts
 *  nothing but a UUID. */
function newSessionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Add server messages to the local transcript. A bubble this tab already drew
 * optimistically has no id yet: give it the server id instead of repeating it.
 */
function mergeServerMessages(
  prev: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  let next = prev;
  for (const msg of incoming) {
    if (msg.id && next.some((m) => m.id === msg.id)) continue;
    const local =
      msg.who === 'agent'
        ? -1
        : next.findIndex((m) => !m.id && m.who === msg.who && m.text.trim() === msg.text);
    next =
      local >= 0
        ? next.map((m, i) => (i === local ? { ...m, id: msg.id } : m))
        : [...next, msg];
  }
  return next;
}

/** Staggered three-dot "the AI is typing" bubble, shown while a turn is in flight. */
function TypingDots({ label }: { label: string }) {
  return (
    <div className="flex justify-start" data-testid="chat-typing" aria-label={label} role="status">
      {/* Local keyframes: a soft opacity wave, no layout animation, no bounce. */}
      <style>{`
        @keyframes reeltor-chat-dot { 0%, 60%, 100% { opacity: .25 } 30% { opacity: 1 } }
      `}</style>
      <div className="flex items-center gap-1 rounded-2xl rounded-bl-sm border border-white/[0.08] bg-surface-elevated px-3.5 py-3">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="h-1.5 w-1.5 rounded-full bg-neutral-400"
            style={{ animation: `reeltor-chat-dot 1.2s ease-in-out ${i * 0.18}s infinite` }}
          />
        ))}
      </div>
    </div>
  );
}

export function ListingChat({
  listingId,
  listingSlug,
  agentName,
  waUrl,
  turnstileSiteKey,
  turnstileLang,
  locale,
  enableReset = false,
  demo = false,
  avoidMobileBottomBar = false,
  labels,
}: ListingChatProps) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  // Capture card (the WhatsApp ask) vs. an inline reply that *also* captured a
  // lead (reply present + continueWa link under it). null = no card.
  const [captureReason, setCaptureReason] = useState<'escalated' | 'limit' | null>(null);
  const [showContinueWa, setShowContinueWa] = useState(false);
  // In-card contact form state.
  const [captureName, setCaptureName] = useState('');
  const [capturePhone, setCapturePhone] = useState('');
  const [captureSending, setCaptureSending] = useState(false);
  const [captureInvalid, setCaptureInvalid] = useState(false);
  // Once the buyer left their contact, never ask again this session.
  const [contactLeft, setContactLeft] = useState(false);
  // Server-reported AI replies left before the capture fallback kicks in. Shown
  // quietly under the conversation only when the API volunteers it (so the buyer
  // gets a gentle heads-up as they approach the per-session cap).
  const [remaining, setRemaining] = useState<number | null>(null);
  // A fresh Turnstile token is needed only for the first message of a session
  // (or after the server tells us the session credential lapsed).
  const [firstSent, setFirstSent] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  // True when the widget failed/timed out without a token. Stops the infinite
  // "Verifying…" copy and surfaces a retry; Send stays gated (no silent skip).
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  // Honeypot: stays empty for real buyers (the field is off-screen). A bot that
  // fills every input populates it and the server silently drops the submit.
  const [hp, setHp] = useState('');

  const sessionIdRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const greetingRef = useRef(labels.greeting);
  greetingRef.current = labels.greeting;
  const messagesLenRef = useRef(messages.length);
  messagesLenRef.current = messages.length;

  // Lazily resolve (or mint) the sessionId. localStorage is unavailable on the
  // server; this only runs on open, by which point we are on the client.
  const ensureSessionId = useCallback((): string => {
    if (sessionIdRef.current) return sessionIdRef.current;
    let id: string | null = null;
    try {
      id = window.localStorage.getItem(sessionKey(listingId));
    } catch {
      // private mode / blocked storage — fall through to a fresh id.
    }
    if (!id) {
      id = newSessionId();
      try {
        window.localStorage.setItem(sessionKey(listingId), id);
      } catch {
        // ignore persistence failure; the in-memory id still works this visit.
      }
    }
    sessionIdRef.current = id;
    return id;
  }, [listingId]);

  const restoreFocusAfterClose = useCallback(() => {
    const restore = previouslyFocusedRef.current ?? triggerRef.current;
    previouslyFocusedRef.current = null;
    if (restore && typeof restore.focus === 'function') {
      // Focus after React commits the unmount so the dialog is gone.
      window.setTimeout(() => restore.focus(), 0);
    }
  }, []);

  const closeDialog = useCallback(() => {
    setOpen(false);
    restoreFocusAfterClose();
  }, [restoreFocusAfterClose]);

  const openDialog = useCallback(() => {
    if (openRef.current) {
      window.setTimeout(() => (inputRef.current ?? dialogRef.current)?.focus(), 0);
      return;
    }
    previouslyFocusedRef.current =
      (document.activeElement as HTMLElement | null) ?? triggerRef.current;
    ensureSessionId();
    if (messagesLenRef.current === 0) {
      setMessages([{ who: 'ai', text: greetingRef.current }]);
    }
    if (!demo) {
      fireListingBeacon(listingId, 'contact_open');
    }
    setOpen(true);
  }, [demo, ensureSessionId, listingId]);

  function handleOpen() {
    if (!open) {
      openDialog();
      return;
    }
    closeDialog();
  }

  useEffect(() => {
    const onOpenRequest = () => {
      openDialog();
    };
    window.addEventListener('reeltor:open-listing-chat', onOpenRequest);
    return () => {
      window.removeEventListener('reeltor:open-listing-chat', onOpenRequest);
    };
  }, [openDialog]);

  // Focus lifecycle: move focus into the dialog composer on open.
  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => {
      (inputRef.current ?? dialogRef.current)?.focus();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open]);

  const onDialogKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      closeDialog();
      return;
    }
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const focusables = listFocusable(dialogRef.current);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !dialogRef.current.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialogRef.current.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }, [closeDialog]);

  const instanceConfig = useInstanceConfig();
  const effectiveCaptchaProvider =
    instanceConfig.captcha.provider !== 'none'
      ? instanceConfig.captcha.provider
      : turnstileSiteKey
        ? 'turnstile'
        : 'none';
  const effectiveTurnstileKey =
    effectiveCaptchaProvider === 'turnstile'
      ? (instanceConfig.captcha.siteKey ?? turnstileSiteKey ?? null)
      : null;
  const captchaRequired =
    effectiveCaptchaProvider === 'altcha' ||
    (effectiveCaptchaProvider === 'turnstile' && Boolean(effectiveTurnstileKey));

  const needsToken = captchaRequired && !firstSent && !turnstileToken;

  // Demo reset command. `/clear` or `/reset` (case-insensitive) wipes the
  // session and starts fresh — only when enableReset is on (demo pages).
  const isResetCommand = enableReset && /^\/(clear|reset)$/i.test(input.trim());

  // Mint a brand-new session and clear all conversation state back to the
  // greeting. A new sessionId means a new server conversation, so the AI starts
  // with no memory and a fresh per-session reply allowance.
  function resetChat() {
    try {
      window.localStorage.removeItem(sessionKey(listingId));
    } catch {
      // ignore storage errors — the in-memory ref reset below still works.
    }
    sessionIdRef.current = null;
    ensureSessionId();
    setMessages([{ who: 'ai', text: labels.greeting }]);
    setInput('');
    setError(false);
    setCaptureReason(null);
    setShowContinueWa(false);
    setContactLeft(false);
    setRemaining(null);
    setFirstSent(false);
    setTurnstileToken(null);
    setTurnstileFailed(false);
    setTurnstileNonce((n) => n + 1);
    setHp('');
    setCaptureName('');
    setCapturePhone('');
    setCaptureInvalid(false);
  }

  const handleTurnstileToken = useCallback((token: string | null) => {
    setTurnstileToken(token);
    if (token) setTurnstileFailed(false);
  }, []);

  const handleTurnstileError = useCallback(() => {
    setTurnstileToken(null);
    setTurnstileFailed(true);
  }, []);

  const retryTurnstile = useCallback(() => {
    setTurnstileFailed(false);
    setTurnstileToken(null);
    setTurnstileNonce((n) => n + 1);
  }, []);

  async function sendMessage(overrideText?: string) {
    const isOverride = typeof overrideText === 'string';
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;
    // Honor the reset command before any token/network gate — it's a local-only
    // action and must work even before the first Turnstile token arrives.
    if (enableReset && /^\/(clear|reset)$/i.test(text)) {
      resetChat();
      return;
    }
    if (needsToken) return;
    const sessionId = ensureSessionId();
    setError(false);
    const optimistic: ChatMessage = { who: 'buyer', text };
    // Remove exactly this bubble on failure: an agent reply may have arrived
    // after it, so "drop the last one" could delete the wrong message.
    const dropOptimistic = () =>
      setMessages((prev) => prev.filter((m) => m !== optimistic));
    setMessages((prev) => [...prev, optimistic]);
    // Clear immediately so the composer is ready for the next question while
    // the reply is in flight; restored on error so a retry costs nothing.
    if (!isOverride) {
      setInput('');
    }
    setSending(true);

    const isFirst = !firstSent;
    const body: Record<string, unknown> = {
      sessionId,
      listingId,
      listingSlug,
      message: text,
      locale,
    };
    if (isFirst && captchaRequired) {
      body.turnstileToken = turnstileToken ?? '';
    }

    try {
      const res = await fetch('/api/listing-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 403) {
        // The session credential lapsed (or the challenge was rejected). Re-arm
        // the invisible widget so the next attempt carries a fresh token —
        // without this the conversation 403s forever once the cookie expires.
        setFirstSent(false);
        setTurnstileToken(null);
        setTurnstileFailed(false);
        setTurnstileNonce((n) => n + 1);
        setError(true);
        setInput(text);
        dropOptimistic();
        return;
      }
      if (!res.ok) throw new Error(`status ${res.status}`);
      const data = (await res.json()) as ChatResponse;

      setFirstSent(true);

      const photos = Array.isArray(data.photos)
        ? data.photos.filter((p) => p && typeof p.url === 'string' && typeof p.alt === 'string')
        : [];
      const offeredSlots = Array.isArray(data.offeredSlots)
        ? data.offeredSlots.filter(
            (s): s is OfferedSlot =>
              Boolean(s) &&
              typeof s.index === 'number' &&
              typeof s.startAt === 'string' &&
              typeof s.label === 'string',
          )
        : [];
      if (data.reply || photos.length > 0 || offeredSlots.length > 0) {
        const reply: ChatMessage = {
          who: 'ai',
          text: data.reply ?? '',
          photos,
          ...(offeredSlots.length > 0 ? { offeredSlots } : {}),
        };
        setMessages((prev) => {
          // The live stream can deliver this same reply before the POST returns.
          const last = prev[prev.length - 1];
          return last?.id && last.who === 'ai' && last.text === reply.text.trim()
            ? [...prev.slice(0, -1), { ...reply, id: last.id }]
            : [...prev, reply];
        });
        if (data.captured) setShowContinueWa(true);
        setRemaining(typeof data.remaining === 'number' ? data.remaining : null);
      }
      // A reply and a capture ask can arrive together (e.g. a viewing hold
      // that needs a contact to confirm). Suppress the ask once the buyer
      // already left their contact.
      if (data.capture && !contactLeft) {
        setCaptureReason(data.captureReason ?? 'limit');
      }
    } catch {
      // Never drop the buyer: surface the error inline, put their text back in
      // the input, and drop the optimistic buyer bubble we just appended so a
      // retry doesn't duplicate it.
      setError(true);
      setInput(text);
      dropOptimistic();
    } finally {
      setSending(false);
    }
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    void sendMessage();
  }

  async function submitContact(e: React.FormEvent) {
    e.preventDefault();
    if (captureSending) return;
    const name = captureName.trim();
    const phone = capturePhone.trim();
    // Cheap pre-flight: the server does the real E.164 normalization.
    if (!name || phone.replace(/\D/g, '').length < 8) {
      setCaptureInvalid(true);
      return;
    }
    setCaptureInvalid(false);
    setError(false);
    setCaptureSending(true);
    try {
      const res = await fetch('/api/listing-chat/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: ensureSessionId(),
          listingId,
          listingSlug,
          name,
          phone,
          locale,
          hp,
        }),
      });
      if (res.status === 400) {
        setCaptureInvalid(true);
        return;
      }
      if (!res.ok) throw new Error(`status ${res.status}`);
      const data = (await res.json()) as { reply?: string };
      setContactLeft(true);
      setCaptureReason(null);
      setShowContinueWa(true);
      if (data.reply) {
        setMessages((prev) => [...prev, { who: 'ai', text: data.reply as string }]);
      }
    } catch {
      setError(true);
    } finally {
      setCaptureSending(false);
    }
  }

  // 2-Way Web Chat history reload + real-time subscription (SSE with polling
  // fallback) so buyers keep their transcript across page refreshes and receive
  // manual agent text, image, and voice-note replies sent from /app/inbox/[id].
  useEffect(() => {
    if (!open || demo) return;
    const sessionId = sessionIdRef.current;
    if (!sessionId || !/^[0-9a-f-]{36}$/i.test(sessionId)) return;

    let cancelled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let es: EventSource | null = null;
    const seenIds = new Set<string>();
    let lastSeenId: string | null = null;

    const toChatMessage = (dto: IncomingWebMessageDto): ChatMessage | null => {
      const text = dto.bodyText?.trim() ?? '';
      const { photos, audioUrl } = resolveMediaFromDto(dto.media);
      if (!text && photos.length === 0 && !audioUrl) return null;
      if (dto.direction === 'in') {
        return { id: dto.id, who: 'buyer', text, photos, audioUrl };
      }
      if (dto.direction === 'out') {
        const who = dto.source === 'manual_agent' ? 'agent' : 'ai';
        return { id: dto.id, who, text, photos, audioUrl };
      }
      return null;
    };

    const mergeHistory = (dtos: IncomingWebMessageDto[]) => {
      const incoming: ChatMessage[] = [];
      for (const dto of dtos) {
        if (dto.id) {
          if (seenIds.has(dto.id)) continue;
          seenIds.add(dto.id);
          lastSeenId = dto.id;
        }
        const msg = toChatMessage(dto);
        if (msg) incoming.push(msg);
      }
      if (incoming.length === 0) return;
      setMessages((prev) => mergeServerMessages(prev, incoming));
    };

    const appendLiveEvent = (dto: IncomingWebMessageDto) => {
      if (dto.id) {
        if (seenIds.has(dto.id)) return;
        seenIds.add(dto.id);
        lastSeenId = dto.id;
      }
      const msg = toChatMessage(dto);
      if (!msg) return;
      // For live SSE events, always render manual agent replies (including media-only),
      // and hydrate prior buyer/AI turns on initial replay without duplicating local optimistic bubbles.
      setMessages((prev) => mergeServerMessages(prev, [msg]));
    };

    const startPolling = () => {
      if (pollTimer || cancelled) return;
      const poll = async () => {
        if (cancelled) return;
        try {
          const qs = lastSeenId ? `?after=${encodeURIComponent(lastSeenId)}` : '';
          const res = await fetch(`/api/listing-chat/${encodeURIComponent(sessionId)}${qs}`, {
            cache: 'no-store',
          });
          if (!res.ok) return;
          const data = (await res.json()) as {
            messages?: IncomingWebMessageDto[];
          };
          if (data.messages && data.messages.length > 0) {
            mergeHistory(data.messages);
          }
        } catch {
          // ignore transient poll failures
        }
      };
      void poll();
      pollTimer = setInterval(() => void poll(), 5000);
    };

    if (typeof EventSource !== 'undefined') {
      try {
        es = new EventSource(`/api/listing-chat/${encodeURIComponent(sessionId)}`);
        es.addEventListener('message', (evt) => {
          try {
            appendLiveEvent(JSON.parse((evt as MessageEvent).data));
          } catch {
            // ignore malformed
          }
        });
        es.addEventListener('fallback', () => {
          es?.close();
          es = null;
          startPolling();
        });
        es.onerror = () => {
          es?.close();
          es = null;
          startPolling();
        };
      } catch {
        startPolling();
      }
    } else {
      startPolling();
    }

    return () => {
      cancelled = true;
      es?.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [open, demo, firstSent]);

  // Keep the latest message in view as the conversation grows.
  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open, sending, captureReason, showContinueWa, remaining]);

  const showCapture = captureReason !== null;
  const quickPrompts = (
    labels.quickPrompts && labels.quickPrompts.length > 0
      ? labels.quickPrompts
      : defaultQuickPrompts(locale)
  ).slice(0, 3);
  const showQuickPrompts =
    messages.length === 1 &&
    messages[0]?.who === 'ai' &&
    !sending &&
    !showCapture;
  const effectiveCaptureTitle =
    !waUrl && !demo
      ? (labels.captureTitleNoWa ?? labels.captureTitle)
      : labels.captureTitle;
  const effectiveCapturePhonePlaceholder =
    !waUrl && !demo
      ? (labels.capturePhonePlaceholderNoWa ?? labels.capturePhonePlaceholder)
      : labels.capturePhonePlaceholder;
  const effectiveCaptureSubmit =
    !waUrl && !demo
      ? (labels.captureSubmitNoWa ?? labels.captureSubmit)
      : labels.captureSubmit;
  const bottomPaddingClass = avoidMobileBottomBar
    ? '[padding-bottom:calc(6rem+env(safe-area-inset-bottom))] md:[padding-bottom:calc(1rem+env(safe-area-inset-bottom))]'
    : '[padding-bottom:calc(1rem+env(safe-area-inset-bottom))]';

  // "Continue on WhatsApp" carries the conversation over, not just a greeting:
  // the page-level prefill (greeting + [#slug] listing anchor) gets the
  // buyer's last question appended (no retyping) PLUS a `[~sessionRef]` token —
  // a prefix of this session's id. The WhatsApp runner uses that token to find
  // the `web:<sessionId>` conversation and adopt it, so the AI on WhatsApp
  // starts with the full web transcript even when no phone was captured.
  const lastBuyerText = [...messages].reverse().find((m) => m.who === 'buyer')?.text;
  const waHref = (() => {
    if (!waUrl) return null;
    const sessionRef = sessionIdRef.current
      ? `[~${sessionIdRef.current.slice(0, 8).toLowerCase()}]`
      : '';
    const handoff = [lastBuyerText ? `"${lastBuyerText}"` : '', sessionRef]
      .filter(Boolean)
      .join('\n');
    if (!handoff) return waUrl;
    // buildWaUrl always emits a ?text= prefill; append to it. The bare-URL
    // branch keeps a misconfigured link valid rather than corrupting it.
    return waUrl.includes('text=')
      ? `${waUrl}${encodeURIComponent(`\n\n${handoff}`)}`
      : `${waUrl}?text=${encodeURIComponent(handoff)}`;
  })();

  return (
    <div
      data-testid="listing-chat-root"
      data-cookie-consent-avoid-bottom="true"
      className={`fixed bottom-0 right-0 z-50 flex flex-col items-end gap-3 px-4 pt-4 ${bottomPaddingClass}`}
      style={{
        paddingRight: 'calc(1rem + env(safe-area-inset-right))',
      }}
    >
      {open && (
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={labels.bubble}
          data-testid="listing-chat-dialog"
          tabIndex={-1}
          onKeyDown={onDialogKeyDown}
          className="flex h-[min(70vh,560px)] w-[min(92vw,380px)] flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-surface/95 shadow-2xl backdrop-blur-xl motion-reduce:transition-none"
        >
          <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
            <span className="text-sm font-medium text-neutral-100">
              {labels.bubble}
            </span>
            <button
              type="button"
              onClick={closeDialog}
              aria-label={labels.close}
              className="-mr-2 grid h-11 w-11 place-items-center rounded-full text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div
            ref={scrollRef}
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            className="flex-1 space-y-3 overflow-y-auto px-4 py-4"
          >
            {messages.map((m, i) => (
              <div
                key={m.id ?? i}
                data-who={m.who}
                className={m.who === 'buyer' ? 'flex justify-end' : 'flex justify-start'}
              >
                <div className="max-w-[84%] space-y-2">
                  {m.who === 'agent' && (
                    <div className="px-1 text-xs font-medium text-sand-200">
                      {agentName}
                    </div>
                  )}
                  {m.text && (
                    <div
                      className={
                        m.who === 'buyer'
                          ? 'rounded-2xl rounded-br-sm bg-sand-200 whitespace-pre-line break-words px-3.5 py-2 text-sm leading-snug text-neutral-950'
                          : m.who === 'agent'
                            ? 'rounded-2xl rounded-bl-sm border border-sand-300/30 bg-sand-300/[0.08] whitespace-pre-line break-words px-3.5 py-2 text-sm leading-snug text-sand-50'
                            : 'rounded-2xl rounded-bl-sm border border-white/[0.08] bg-surface-elevated whitespace-pre-line break-words px-3.5 py-2 text-sm leading-snug text-neutral-200'
                      }
                    >
                      {m.who === 'buyer' ? m.text : <LinkedText text={m.text} />}
                    </div>
                  )}
                  {m.audioUrl && (
                    <div className="rounded-xl border border-white/[0.08] bg-surface-elevated p-2">
                      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
                      <audio controls preload="none" src={m.audioUrl} className="h-8 w-full max-w-[240px]" />
                    </div>
                  )}
                  {m.who !== 'buyer' && m.photos && m.photos.length > 0 && (
                    <div
                      data-testid="chat-photo-strip"
                      className={m.photos.length === 1 ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2'}
                    >
                      {m.photos.map((p, photoIndex) => (
                        <figure
                          key={p.id ?? `${p.url}-${photoIndex}`}
                          className="relative overflow-hidden rounded-xl border border-white/[0.08] bg-surface-elevated"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={p.url}
                            alt={p.alt}
                            loading="lazy"
                            className="aspect-[4/3] w-full object-cover"
                          />
                          {p.isAiEnhanced && labels.aiEnhancedBadge && (
                            <figcaption className={`absolute bottom-1.5 left-1.5 ${LISTING_MEDIA_BADGE}`}>
                              {labels.aiEnhancedBadge}
                            </figcaption>
                          )}
                        </figure>
                      ))}
                    </div>
                  )}
                  {m.who === 'ai' && m.offeredSlots && m.offeredSlots.length > 0 && (
                    <div
                      data-testid="chat-offered-slots"
                      className="flex flex-wrap gap-1.5 pt-1"
                    >
                      {m.offeredSlots.map((slot) => {
                        const isLatest = i === messages.length - 1;
                        return (
                          <button
                            key={`${slot.index}-${slot.startAt}`}
                            type="button"
                            disabled={sending || !isLatest}
                            onClick={() => {
                              const choice = String(slot.index);
                              if (needsToken) {
                                setInput(choice);
                                inputRef.current?.focus();
                                return;
                              }
                              void sendMessage(choice);
                            }}
                            className="rounded-full border border-sand-300/30 bg-sand-300/[0.08] px-3 py-1.5 text-xs font-medium text-sand-100 transition-colors duration-150 ease-out hover:border-sand-300/60 hover:bg-sand-300/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {slot.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ))}

            {showQuickPrompts && (
              <div
                data-testid="chat-quick-prompts"
                className="flex flex-wrap gap-1.5 pt-1"
              >
                {quickPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => {
                      if (needsToken) {
                        setInput(prompt);
                        inputRef.current?.focus();
                        return;
                      }
                      void sendMessage(prompt);
                    }}
                    className="rounded-full border border-white/[0.12] bg-surface-elevated px-3 py-1.5 text-left text-xs font-medium text-neutral-200 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:bg-surface-hover hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {sending && <TypingDots label={labels.typing} />}

            {remaining !== null && remaining > 0 && !showCapture && (
              <div
                data-testid="chat-remaining"
                className="text-right font-mono text-xs leading-none tabular-nums text-neutral-400"
              >
                {labels.remainingLabel
                  ? labels.remainingLabel.replace('{count}', String(remaining))
                  : remaining}
              </div>
            )}

            {showCapture && (
              <div className="border-t border-white/[0.08] pt-4">
                <div className="text-sm font-medium text-neutral-100">
                  {effectiveCaptureTitle}
                </div>
                <div className="mt-1 text-xs leading-relaxed text-neutral-400">
                  {labels.captureBody}
                </div>
                {/* Demo: no human staffs the inbox, so don't harvest a lead
                    nobody acts on. Lead with "Keep asking here" (primary) and
                    keep a single "Continue on WhatsApp" CTA below. The contact
                    FORM is suppressed entirely. */}
                {demo && (
                  <button
                    type="button"
                    onClick={() => setCaptureReason(null)}
                    className="mt-3 inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-sand-200 px-4 py-2.5 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
                  >
                    {labels.captureKeepAsking}
                  </button>
                )}
                {!demo && !contactLeft && (
                  <form method="post" onSubmit={submitContact} className="mt-3 space-y-2.5">
                    <div className="grid gap-1.5">
                      <label htmlFor="listing-chat-capture-name" className="text-xs font-medium text-neutral-300">
                        {labels.captureNamePlaceholder}
                      </label>
                      <input
                        id="listing-chat-capture-name"
                        type="text"
                        value={captureName}
                        onChange={(e) => setCaptureName(e.target.value)}
                        placeholder={labels.captureNamePlaceholder}
                        autoComplete="name"
                        className="w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-3.5 py-2.5 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <label htmlFor="listing-chat-capture-phone" className="text-xs font-medium text-neutral-300">
                        {effectiveCapturePhonePlaceholder}
                      </label>
                      <input
                        id="listing-chat-capture-phone"
                        type="tel"
                        value={capturePhone}
                        onChange={(e) => setCapturePhone(e.target.value)}
                        placeholder={effectiveCapturePhonePlaceholder}
                        autoComplete="tel"
                        aria-invalid={captureInvalid}
                        aria-describedby={captureInvalid ? 'listing-chat-capture-phone-error' : undefined}
                        className="w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-3.5 py-2.5 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                      />
                    </div>
                    {/* Honeypot: off-screen, never shown to a real buyer. Bots that
                        auto-fill every field trip it and the server drops the submit.
                        The name is a non-standard token (NOT company/email/name/etc.)
                        so browser/password-manager autofill won't populate it and
                        silently discard a legitimate lead. */}
                    <input
                      type="text"
                      name="hp_contact"
                      tabIndex={-1}
                      autoComplete="off"
                      aria-hidden="true"
                      value={hp}
                      onChange={(e) => setHp(e.target.value)}
                      style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, opacity: 0 }}
                    />
                    {captureInvalid && (
                      <div
                        id="listing-chat-capture-phone-error"
                        role="alert"
                        className="text-xs leading-snug text-rose-300"
                      >
                        {labels.captureInvalidPhone}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={captureSending}
                      className="inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-sand-200 px-4 py-2.5 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {effectiveCaptureSubmit}
                    </button>
                  </form>
                )}
                {waHref && (
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      if (!demo) fireListingBeacon(listingId, 'wa_click');
                    }}
                    className="mt-2 inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-white/[0.1] bg-surface-elevated px-4 py-2.5 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
                  >
                    {labels.continueWa}
                  </a>
                )}
                {/* Real listings keep the secondary "keep asking" dismiss link on
                    an escalated card. On demo this action is already the PRIMARY
                    button above, so don't render it twice. */}
                {!demo && captureReason === 'escalated' && (
                  <button
                    type="button"
                    onClick={() => setCaptureReason(null)}
                    className="mt-2 inline-flex min-h-10 w-full items-center justify-center text-xs text-neutral-400 underline-offset-4 transition-colors duration-150 ease-out hover:text-neutral-200 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                  >
                    {labels.captureKeepAsking}
                  </button>
                )}
              </div>
            )}

            {showContinueWa && !showCapture && waHref && (
              <a
                href={waHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  if (!demo) fireListingBeacon(listingId, 'wa_click');
                }}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-xl bg-sand-200 px-4 py-2.5 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
              >
                {labels.continueWa}
              </a>
            )}

            {error && (
              <div className="text-xs leading-snug text-rose-300">{labels.error}</div>
            )}
          </div>

          {!showCapture && (
            <form method="post" onSubmit={onSubmit} className="border-t border-white/[0.08] p-3">
              {captchaRequired && !firstSent && (
                <div className="mb-2 space-y-1.5">
                  {effectiveCaptchaProvider === 'altcha' ? (
                    <AltchaField
                      locale={locale}
                      onToken={handleTurnstileToken}
                      onError={handleTurnstileError}
                      resetNonce={turnstileNonce}
                    />
                  ) : effectiveTurnstileKey ? (
                    <TurnstileField
                      siteKey={effectiveTurnstileKey}
                      language={turnstileLang}
                      onToken={handleTurnstileToken}
                      onError={handleTurnstileError}
                      resetNonce={turnstileNonce}
                    />
                  ) : null}
                  {needsToken && !turnstileFailed && (
                    <div className="text-xs leading-snug text-neutral-400" role="status">
                      {labels.verifying}
                    </div>
                  )}
                  {turnstileFailed && (
                    <div className="space-y-1.5" role="alert">
                      <div className="text-xs leading-snug text-rose-300">
                        {labels.verificationFailed}
                      </div>
                      <button
                        type="button"
                        onClick={retryTurnstile}
                        className="text-xs font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                      >
                        {labels.verificationRetry}
                      </button>
                    </div>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                <input
                  ref={inputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={labels.placeholder}
                  aria-label={labels.placeholder}
                  autoComplete="off"
                  enterKeyHint="send"
                  className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/[0.08] bg-surface-elevated px-3.5 py-2.5 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                />
                <button
                  type="submit"
                  disabled={sending || input.trim().length === 0 || (needsToken && !isResetCommand)}
                  className="min-h-11 shrink-0 rounded-xl bg-sand-200 px-4 py-2.5 text-sm font-medium text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {labels.send}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      <button
        ref={triggerRef}
        type="button"
        onClick={handleOpen}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={labels.bubble}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-white/[0.12] bg-surface-elevated/95 px-4 py-2.5 text-sm font-medium text-neutral-100 shadow-xl backdrop-blur-xl transition-colors duration-150 ease-out hover:border-sand-300/40 hover:bg-surface-hover hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
      >
        <ChatCircle size={18} aria-hidden="true" />
        {/* The bar right below it says the same in words. */}
        <span className={avoidMobileBottomBar ? 'hidden md:inline' : undefined}>{labels.bubble}</span>
      </button>
    </div>
  );
}
