import { buildViewingRequestedEmail } from '@reeltor/storage-notify/notify';
import { buildViewingIcs, viewingIcsUid } from '@reeltor/scheduling';
import { sendWorkerEmail } from './email-sender.js';

const DEFAULT_TIMEOUT_MS = 15_000;

export interface ViewingRequestEmailPayload {
  to: string;
  agentDisplayName: string;
  agentLocale: 'en' | 'es-AR' | 'pt-BR';
  buyerName: string;
  whenText: string;
  listingLabel: string | null;
  inboxHref: string;
  calendar?: {
    viewingId: string;
    startAtIso: string;
    endAtIso: string;
    method?: 'REQUEST' | 'CANCEL';
    sequence?: number;
  };
}

export async function deliverViewingRequestEmail(
  payload: ViewingRequestEmailPayload,
  idempotencyKey: string,
  deps: {
    fetchImpl?: typeof fetch;
    apiKey?: string;
    from?: string;
    timeoutMs?: number;
  } = {},
): Promise<void> {
  const cancel = payload.calendar?.method === 'CANCEL';
  const { subject, html } = cancel
    ? viewingCancelledCopy(payload)
    : buildViewingRequestedEmail(payload);
  const attachments = payload.calendar
    ? [
        {
          filename: 'viewing.ics',
          content: Buffer.from(
            buildViewingIcs({
              uid: viewingIcsUid(payload.calendar.viewingId),
              startUtc: new Date(payload.calendar.startAtIso),
              endUtc: new Date(payload.calendar.endAtIso),
              summary: payload.listingLabel
                ? `Viewing: ${payload.listingLabel}`
                : 'Viewing',
              description: payload.buyerName
                ? `Buyer: ${payload.buyerName}`
                : undefined,
              location: payload.listingLabel ?? undefined,
              organizerEmail: payload.to,
              sequence: payload.calendar.sequence ?? (cancel ? 1 : 0),
              method: cancel ? 'CANCEL' : 'REQUEST',
              status: cancel ? 'CANCELLED' : 'TENTATIVE',
              url: payload.inboxHref,
            }),
            'utf8',
          ),
          contentType: `text/calendar; method=${cancel ? 'CANCEL' : 'REQUEST'}`,
        },
      ]
    : undefined;

  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const apiKey = deps.apiKey ?? process.env.RESEND_API_KEY;
  const emailProvider = process.env.EMAIL_PROVIDER?.toLowerCase();
  if (!apiKey && deps.fetchImpl && emailProvider !== 'log') {
    throw new Error('viewing request email transport is not configured');
  }

  let res: Awaited<ReturnType<typeof sendWorkerEmail>>;
  try {
    res = await sendWorkerEmail(
      {
        to: payload.to,
        from: deps.from,
        subject,
        html,
        idempotencyKey,
        attachments,
      },
      {
        fetchImpl: deps.fetchImpl,
        apiKey,
        from: deps.from,
        timeoutMs,
      },
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes('timed out')) {
      throw new Error(`viewing request email timed out after ${timeoutMs}ms`);
    }
    throw err;
  }

  if (!res.sent) {
    throw new Error(
      `viewing request email rejected (${res.status ?? res.detail ?? 'unknown'})`,
    );
  }
}

function viewingCancelledCopy(payload: ViewingRequestEmailPayload): {
  subject: string;
  html: string;
} {
  const label = payload.listingLabel?.trim() || fallbackListing(payload.agentLocale);
  const when = payload.whenText;
  if (payload.agentLocale === 'es-AR') {
    return {
      subject: `Visita cancelada: ${label}`,
      html: `<p>Hola ${payload.agentDisplayName},</p><p>Se canceló la visita de ${payload.buyerName} (${when}) para ${label}.</p><p><a href="${payload.inboxHref}">Abrir bandeja</a></p>`,
    };
  }
  if (payload.agentLocale === 'pt-BR') {
    return {
      subject: `Visita cancelada: ${label}`,
      html: `<p>Olá ${payload.agentDisplayName},</p><p>A visita de ${payload.buyerName} (${when}) para ${label} foi cancelada.</p><p><a href="${payload.inboxHref}">Abrir caixa de entrada</a></p>`,
    };
  }
  return {
    subject: `Viewing cancelled: ${label}`,
    html: `<p>Hi ${payload.agentDisplayName},</p><p>The viewing with ${payload.buyerName} (${when}) for ${label} was cancelled.</p><p><a href="${payload.inboxHref}">Open inbox</a></p>`,
  };
}

function fallbackListing(locale: 'en' | 'es-AR' | 'pt-BR'): string {
  if (locale === 'es-AR') return 'una propiedad';
  if (locale === 'pt-BR') return 'um imóvel';
  return 'a listing';
}
