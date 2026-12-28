import {
  DeliveryUnknownError,
  isTelegramPeerJid,
  jidToE164,
  OutsideWindowError,
  type MessagingTransportKind,
} from './types';

/**
 * What became of a message that could not be confirmed:
 *  - `rejected`: the provider said no and would say it again. Tell the person
 *    waiting for it some other way.
 *  - `unknown`: it may have arrived. Never send it again.
 *  - `not_sent`: it never got there. Sending it again is safe.
 */
export type SendFailure = 'rejected' | 'unknown' | 'not_sent';

/** The provider, or our own check of the address, refused the message. */
export class SendRejectedError extends Error {
  readonly status?: number;
  readonly code?: string | number;

  constructor(
    message: string,
    details: { status?: number; code?: string | number } = {},
  ) {
    super(message);
    this.name = 'SendRejectedError';
    this.status = details.status;
    this.code = details.code;
  }
}

/** The message never reached the provider, or it asked us to come back later. */
export class NotSentError extends Error {
  readonly status?: number;
  readonly code?: string | number;
  readonly rateLimited: boolean;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    details: {
      status?: number;
      code?: string | number;
      rateLimited?: boolean;
      retryAfterSeconds?: number;
    } = {},
  ) {
    super(message);
    this.name = 'NotSentError';
    this.status = details.status;
    this.code = details.code;
    this.rateLimited = details.rateLimited ?? false;
    this.retryAfterSeconds = details.retryAfterSeconds;
  }
}

/**
 * Every sender decides by this. The transports type whatever goes wrong from the
 * request on, so any other error happened before it: nothing was sent.
 */
export function classifySendFailure(err: unknown): SendFailure {
  if (err instanceof DeliveryUnknownError) return 'unknown';
  if (err instanceof SendRejectedError || err instanceof OutsideWindowError) {
    return 'rejected';
  }
  return 'not_sent';
}

/** Short code for the message row, shown in the inbox and in logs. */
export function sendFailureCode(err: unknown): string {
  if (err instanceof OutsideWindowError) return 'outside_window';
  if (err instanceof DeliveryUnknownError) return err.reason;
  if (err instanceof SendRejectedError) return 'provider_rejected';
  return err instanceof NotSentError && err.rateLimited
    ? 'rate_limited'
    : 'not_sent';
}

const NEVER_LEFT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** `fetch` itself threw: no answer from the provider. */
export function requestFailure(
  provider: string,
  what: string,
  err: unknown,
): DeliveryUnknownError | NotSentError {
  const { name, code, message, cause } = (err ?? {}) as {
    name?: string;
    code?: string;
    message?: string;
    cause?: { code?: string };
  };
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new DeliveryUnknownError(
      `${what} timed out or aborted`,
      `${provider}_timeout`,
    );
  }
  const reason = cause?.code ?? code;
  if (reason && NEVER_LEFT.has(reason)) {
    return new NotSentError(`${what} could not connect (${reason})`, {
      code: reason,
    });
  }
  return new DeliveryUnknownError(
    message || `${what} failed`,
    `${provider}_network_error`,
  );
}

/** The provider answered with an error. */
export function answerFailure(
  provider: string,
  message: string,
  details: {
    status: number;
    code?: string | number;
    rateLimited?: boolean;
    retryAfterSeconds?: number;
  },
): DeliveryUnknownError | NotSentError | SendRejectedError {
  const { status } = details;
  if (details.rateLimited || status === 429 || status === 425) {
    return new NotSentError(message, { ...details, rateLimited: true });
  }
  if (status >= 400 && status < 500 && status !== 408) {
    return new SendRejectedError(message, details);
  }
  return new DeliveryUnknownError(message, `${provider}_http_${status}`);
}

const RATE_LIMIT_WAITS_MS = [500, 1_500];
const RATE_LIMIT_MAX_WAIT_MS = 5_000;

/** Wait out a short rate limit. A long one is left to whoever asked. */
export async function retryRateLimited<T>(send: () => Promise<T>): Promise<T> {
  for (const wait of RATE_LIMIT_WAITS_MS) {
    try {
      return await send();
    } catch (err) {
      if (!(err instanceof NotSentError) || !err.rateLimited) throw err;
      const ms = Math.max(wait, (err.retryAfterSeconds ?? 0) * 1_000);
      if (ms > RATE_LIMIT_MAX_WAIT_MS) throw err;
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
  }
  return send();
}

/**
 * The digits of a WhatsApp address, or of a bare phone number. Null for anyone
 * else: the digits of a Telegram chat or of a group are a stranger's phone.
 */
export function whatsappNumber(peerId: string): string | null {
  const e164 = /^\+?\d{8,15}$/.test(peerId.trim())
    ? peerId.trim()
    : jidToE164(peerId);
  return e164 && /^\+?\d+$/.test(e164) ? e164.replace('+', '') : null;
}

/** Whether a channel of this kind can write to this address. */
export function ownsAddress(
  kind: MessagingTransportKind,
  peerId: string,
): boolean {
  switch (kind) {
    case 'telegram':
      return isTelegramPeerJid(peerId);
    case 'meta-cloud':
    case 'evolution':
      return whatsappNumber(peerId) !== null;
    case 'fake':
      return isTelegramPeerJid(peerId) || whatsappNumber(peerId) !== null;
    case 'disabled':
      return false;
  }
}

export function foreignAddress(kind: MessagingTransportKind): SendRejectedError {
  return new SendRejectedError(`Not an address ${kind} can write to`, {
    code: 'foreign_address',
  });
}
