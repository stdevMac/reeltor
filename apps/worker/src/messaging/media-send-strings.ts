import type { Locale } from '@reeltor/i18n';

export interface MediaSendStrings {
  /** Buyer-facing caption that rides the approved video. */
  videoCaption: string;
  /** Agent-facing proposal line; `label` = listing label. The engine appends
   *  the shared APPROVAL_HINT after this, so DON'T repeat the "reply OK" here. */
  proposeVideo: (label: string) => string;
  /** Agent-facing nudge when no ready video exists (`label` + generator deep-link). */
  noVideoNudge: (label: string, link: string) => string;
  /**
   * Agent-facing note when AI auto-replies (or media sends) can't be metered
   * because message credits are exhausted. Used for video OK *and* the general
   * 0-balance answer gate so the agent knows *why* buyers only get escalations.
   */
  noCredits: string;
  /** Agent-facing note when the daily voice-reply ceiling is reached. */
  voiceCapReached: string;
  /** Agent-facing confirmation after a dictated or typed lead note is stored. */
  noteSaved: (note: string) => string;
  /** Agent-facing reply when the resolved thread has no lead row yet. */
  noteNoLead: string;
}

/**
 * Defined INLINE here (not in the packages/i18n catalog) to keep this change
 * confined to wa-runner — the web i18n catalogs are owned by parallel lanes.
 * Mirrors the APPROVAL_HINT / sendNoPendingNote inline-record convention.
 */
export const MEDIA_SEND_STRINGS: Record<Locale, MediaSendStrings> = {
  'es-AR': {
    videoCaption: 'Te paso el video de la propiedad 👇',
    proposeVideo: (label) => `El comprador quiere ver el video de ${label}. ¿Lo envío?`,
    noVideoNudge: (label, link) =>
      `El comprador pidió el video de ${label}, pero todavía no hay uno generado. Generá uno acá: ${link}`,
    noCredits:
      'Te quedaste sin créditos de respuestas de IA. Los compradores siguen llegando, pero no respondo solo hasta que recargues en Facturación.',
    voiceCapReached:
      'Llegaste al limite diario de respuestas por voz. Sigo respondiendo por texto hasta manana.',
    noteSaved: (note) => `Anotado en el lead: ${note}`,
    noteNoLead:
      'Todavia no hay un lead creado para esa conversacion, asi que no guarde la nota.',
  },
  'pt-BR': {
    videoCaption: 'Aqui está o vídeo do imóvel 👇',
    proposeVideo: (label) => `O comprador quer ver o vídeo de ${label}. Posso enviar?`,
    noVideoNudge: (label, link) =>
      `O comprador pediu o vídeo de ${label}, mas ainda não há um. Gere um aqui: ${link}`,
    noCredits:
      'Você ficou sem créditos de respostas de IA. Os compradores ainda chegam, mas eu não respondo sozinho até recarregar em Cobrança.',
    voiceCapReached:
      'Voce atingiu o limite diario de respostas por voz. Continuo respondendo por texto ate amanha.',
    noteSaved: (note) => `Anotado no lead: ${note}`,
    noteNoLead:
      'Ainda nao existe um lead para essa conversa, entao nao guardei a nota.',
  },
  en: {
    videoCaption: "Here's the listing video 👇",
    proposeVideo: (label) => `The buyer wants to see the video for ${label}. Send it?`,
    noVideoNudge: (label, link) =>
      `The buyer asked for the video of ${label}, but there isn't one yet. Generate one here: ${link}`,
    noCredits:
      "You're out of AI reply credits. Buyers are still received, but I won't auto-reply until you top up in Billing.",
    voiceCapReached:
      'You hit the daily voice-reply limit. I will keep answering in text until tomorrow.',
    noteSaved: (note) => `Saved to the lead: ${note}`,
    noteNoLead:
      'There is no lead for that conversation yet, so I did not save the note.',
  },
};
