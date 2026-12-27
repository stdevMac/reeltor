import { buildViewingRequestedEmail, emailBrand, greet } from '@reeltor/storage-notify/notify';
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
    : buildViewingRequestedEmail({ ...payload, brand: await emailBrand() });
  const ics = ICS_COPY[payload.agentLocale];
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
                ? `${ics.viewing}: ${payload.listingLabel}`
                : ics.viewing,
              description: payload.buyerName
                ? `${ics.buyer}: ${payload.buyerName}`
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

const ICS_COPY = {
  en: { viewing: 'Viewing', buyer: 'Buyer' },
  'es-AR': { viewing: 'Visita', buyer: 'Comprador' },
  'pt-BR': { viewing: 'Visita', buyer: 'Comprador' },
} as const;

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function viewingCancelledCopy(payload: ViewingRequestEmailPayload): {
  subject: string;
  html: string;
} {
  const label = payload.listingLabel?.trim() || fallbackListing(payload.agentLocale);
  // buyerName comes from an anonymous booking form: escape everything that
  // lands in the HTML body (the subject is plain text and stays raw).
  const agent = escapeHtml(payload.agentDisplayName);
  const buyer = escapeHtml(payload.buyerName);
  const when = escapeHtml(payload.whenText);
  const safeLabel = escapeHtml(label);
  const href = escapeHtml(payload.inboxHref);
  if (payload.agentLocale === 'es-AR') {
    return {
      subject: `Visita cancelada: ${label}`,
      html: `<p>${greet('Hola', agent)}</p><p>Se canceló la visita de ${buyer} (${when}) para ${safeLabel}.</p><p><a href="${href}">Abrir bandeja</a></p>`,
    };
  }
  if (payload.agentLocale === 'pt-BR') {
    return {
      subject: `Visita cancelada: ${label}`,
      html: `<p>${greet('Olá', agent)}</p><p>A visita de ${buyer} (${when}) para ${safeLabel} foi cancelada.</p><p><a href="${href}">Abrir caixa de entrada</a></p>`,
    };
  }
  return {
    subject: `Viewing cancelled: ${label}`,
    html: `<p>${greet('Hi', agent)}</p><p>The viewing with ${buyer} (${when}) for ${safeLabel} was cancelled.</p><p><a href="${href}">Open inbox</a></p>`,
  };
}

function fallbackListing(locale: 'en' | 'es-AR' | 'pt-BR'): string {
  if (locale === 'es-AR') return 'una propiedad';
  if (locale === 'pt-BR') return 'um imóvel';
  return 'a listing';
}
