/**
 * What an agent's WhatsApp can do, decided in one place: the worker, the pages,
 * the inbox and the alarms all ask `whatsappPairing`. Kept free of the database
 * client; `loadWhatsappPairing` reads what it needs.
 */

/** The WhatsApp part of the instance settings (`resolveMessagingConfig` has it). */
export interface WhatsappServer {
  waTransport: 'disabled' | 'meta-cloud' | 'evolution' | 'fake';
  metaAccessToken: string | null;
  metaPhoneNumberId: string | null;
  metaDisplayPhoneNumber: string | null;
  evolutionApiUrl: string | null;
  evolutionApiKey: string | null;
}

export interface WhatsappSessionRow {
  connectionType: string;
  phoneNumberId: string | null;
  displayPhoneNumber: string | null;
  workJid: string | null;
  lastConnectedAt: Date | null;
  lastDisconnectReason: string | null;
}

export interface WhatsappPairing {
  /**
   * WhatsApp works for this agent: the page says connected, the inbox lets them
   * write, and the worker starts it at boot. Never true after they disconnected.
   */
  usable: boolean;
  page: 'connected' | 'disconnected' | 'no_session';
  /** The number buyers write to. Known before it is usable, and after. */
  ownJid: string | null;
  /** For links on public pages: only a number this agent connected themselves. */
  publicE164: string | null;
  /** What Meta sends from; null on any other transport. */
  metaPhoneNumberId: string | null;
  /** The phone the agent writes from, when it is not the number of the buyers. */
  agentJid: string | null;
  /** The saved personal number is the number of the buyers. */
  sameNumber: boolean;
  /** Where the agent is told things. A number cannot write to itself. */
  noticesTo: 'whatsapp' | 'email';
  /** What the row says about this transport, for dates and reasons. */
  session: WhatsappSessionRow | null;
}

const digits = (phone: string | null | undefined): string =>
  (phone ?? '').replace(/\D/g, '');

/** A JID may name a device (`549…:12@…`); buyers write to the number. */
function phoneJid(value: string | null): string | null {
  const text = value?.trim();
  if (!text) return null;
  if (!text.includes('@')) {
    return digits(text) ? `${digits(text)}@s.whatsapp.net` : null;
  }
  const number = /^\+?(\d+)(?::\d+)?@/.exec(text);
  return number ? `${number[1]}@s.whatsapp.net` : text;
}

/**
 * What a row says on this transport, or null when it is about the other one.
 * v1.4.0 only named the transport when the agent pressed Connect, and a scan
 * wrote nothing but `workJid`, so its rows can be about both.
 */
function readRow(
  row: WhatsappSessionRow,
  transport: WhatsappServer['waTransport'],
): { jid: string | null; phoneNumberId: string | null } | null {
  const ofEvolution = row.connectionType === 'evolution';
  const metaJid = phoneJid(row.displayPhoneNumber);
  const jid = phoneJid(row.workJid);
  // The row of a Meta number has that number twice. Another one was scanned.
  const scanned = jid !== null && jid !== metaJid;
  const metaId = ofEvolution ? null : row.phoneNumberId;
  const ofMeta = row.connectionType === 'meta-cloud' || metaId !== null;
  switch (transport) {
    case 'meta-cloud':
      if (ofEvolution) return null;
      return { jid: metaJid ?? (ofMeta ? jid : null), phoneNumberId: metaId };
    case 'evolution':
      if (ofMeta && !scanned) return null;
      return { jid, phoneNumberId: null };
    default:
      return {
        jid: ofEvolution || (scanned && !ofMeta) ? jid : (metaJid ?? jid),
        phoneNumberId: null,
      };
  }
}

export function whatsappPairing(
  server: WhatsappServer,
  row: WhatsappSessionRow | null | undefined,
  personalNumber: string | null | undefined,
): WhatsappPairing {
  const { waTransport } = server;
  const read = row ? readRow(row, waTransport) : null;
  const session = read ? row! : null;
  const connected = session !== null && session.lastConnectedAt !== null;
  // A phone can be unlinked. A Meta number is only off when the agent said so;
  // any other reason is about a start that failed, or about a phone.
  const reason = session?.lastDisconnectReason ?? null;
  const off =
    waTransport === 'meta-cloud'
      ? reason === 'manual_disconnect'
      : reason !== null;

  let metaPhoneNumberId: string | null = null;
  let ownJid = read?.jid ?? null;
  let usable = false;
  switch (waTransport) {
    case 'meta-cloud': {
      metaPhoneNumberId = read?.phoneNumberId ?? server.metaPhoneNumberId;
      ownJid ??= phoneJid(server.metaDisplayPhoneNumber);
      usable =
        Boolean(server.metaAccessToken && metaPhoneNumberId) &&
        // Nothing stored yet, or a row that never got as far as a number.
        (row == null || (read !== null && !off && (connected || !read.jid)));
      break;
    }
    case 'evolution':
      usable =
        Boolean(server.evolutionApiUrl && server.evolutionApiKey) &&
        Boolean(read?.jid && connected && !off);
      break;
    case 'fake':
      usable = !off;
      break;
    case 'disabled':
      break;
  }

  const personalJid = digits(personalNumber) ? phoneJid(personalNumber!) : null;
  const sameNumber = personalJid !== null && personalJid === ownJid;
  const agentJid = sameNumber ? null : personalJid;
  return {
    usable,
    page: usable ? 'connected' : off ? 'disconnected' : 'no_session',
    ownJid,
    publicE164: /^\d{6,15}@/.test(read?.jid ?? '')
      ? `+${digits(read!.jid!.split('@')[0])}`
      : null,
    metaPhoneNumberId,
    agentJid,
    sameNumber,
    noticesTo: usable && agentJid ? 'whatsapp' : 'email',
    session,
  };
}

/** Same reading of the settings as `resolveMessagingConfig`. */
export function whatsappServerOf(
  settings: Record<string, string | undefined>,
): WhatsappServer {
  const value = (key: string) => settings[key]?.trim() || null;
  const kind = value('WA_TRANSPORT')?.toLowerCase();
  return {
    waTransport:
      kind === 'meta-cloud' || kind === 'evolution' || kind === 'fake'
        ? kind
        : 'disabled',
    metaAccessToken: value('WA_META_ACCESS_TOKEN'),
    metaPhoneNumberId: value('WA_META_PHONE_NUMBER_ID'),
    metaDisplayPhoneNumber: value('WA_META_DISPLAY_PHONE_NUMBER'),
    evolutionApiUrl: value('EVOLUTION_API_URL'),
    evolutionApiKey: value('EVOLUTION_API_KEY'),
  };
}
