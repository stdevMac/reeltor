import type { Locale } from '@reeltor/i18n';

export interface MediaSendStrings {
  /** Buyer-facing caption that rides the approved video. */
  videoCaption: string;
  /** Agent-facing proposal line; `label` = listing label. The engine appends
   *  the shared APPROVAL_HINT after this, so DON'T repeat the "reply OK" here. */
  proposeVideo: (label: string) => string;
  /** Agent-facing question for a parked photo batch; same rule as above. */
  proposePhotos: (caption: string) => string;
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
    proposePhotos: (caption) =>
      `El comprador pidió fotos de la propiedad. ¿Las envío?${caption ? `\n\n${caption}` : ''}`,
    noVideoNudge: (label, link) =>
      `El comprador pidió el video de ${label}, pero todavía no hay uno generado. Generá uno acá: ${link}`,
    noCredits:
      'Llegaste al tope mensual de respuestas de IA que fijó tu equipo. Los mensajes de los compradores te esperan en la bandeja: no respondo solo hasta el mes que viene o hasta que suban el tope.',
    voiceCapReached:
      'Llegaste al límite diario de respuestas por voz. Sigo respondiendo por texto hasta mañana.',
    noteSaved: (note) => `Anotado en el lead: ${note}`,
    noteNoLead:
      'Todavía no hay un lead creado para esa conversación, así que no guardé la nota.',
  },
  'pt-BR': {
    videoCaption: 'Aqui está o vídeo do imóvel 👇',
    proposeVideo: (label) => `O comprador quer ver o vídeo de ${label}. Posso enviar?`,
    proposePhotos: (caption) =>
      `O comprador pediu fotos do imóvel. Posso enviar?${caption ? `\n\n${caption}` : ''}`,
    noVideoNudge: (label, link) =>
      `O comprador pediu o vídeo de ${label}, mas ainda não há um. Gere um aqui: ${link}`,
    noCredits:
      'Você atingiu o limite mensal de respostas de IA definido pela sua equipe. As mensagens dos compradores ficam na sua caixa de entrada: não respondo sozinho até o próximo mês ou até aumentarem o limite.',
    voiceCapReached:
      'Você atingiu o limite diário de respostas por voz. Continuo respondendo por texto até amanhã.',
    noteSaved: (note) => `Anotado no lead: ${note}`,
    noteNoLead:
      'Ainda não existe um lead para essa conversa, então não guardei a nota.',
  },
  en: {
    videoCaption: "Here's the listing video 👇",
    proposeVideo: (label) => `The buyer wants to see the video for ${label}. Send it?`,
    proposePhotos: (caption) =>
      `The buyer asked for photos of the property. Send them?${caption ? `\n\n${caption}` : ''}`,
    noVideoNudge: (label, link) =>
      `The buyer asked for the video of ${label}, but there isn't one yet. Generate one here: ${link}`,
    noCredits:
      "You reached the monthly AI reply limit your team set. Messages from buyers wait for you in the inbox: I won't answer on my own until next month, or until the limit is raised.",
    voiceCapReached:
      'You hit the daily voice-reply limit. I will keep answering in text until tomorrow.',
    noteSaved: (note) => `Saved to the lead: ${note}`,
    noteNoLead:
      'There is no lead for that conversation yet, so I did not save the note.',
  },
};
