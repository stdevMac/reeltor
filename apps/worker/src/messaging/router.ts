import {
  isBroadcastJid,
  isGroupJid,
  type IncomingMessage,
  type InboundMedia,
} from './transport/index';
// IncomingMessage carries optional adReferral for CTWA attribution.

export interface RouterContext {
  agentUserId: string;
  agentPersonalJid: string;
  agentWorkOwnJid: string;
}

export type ClassifiedEvent =
  | { kind: 'ignore'; reason: 'group' | 'broadcast' | 'self' }
  | {
      kind: 'command_channel';
      agentUserId: string;
      text: string;
      timestamp: Date;
      quotedMessageId: string | null;
      nonTextKind: string | null;
      media: InboundMedia | null;
      providerTranscript: string | null;
    }
  | {
      kind: 'buyer_message';
      agentUserId: string;
      buyerJid: string;
      buyerName: string | null;
      text: string;
      timestamp: Date;
      providerMessageId: string | null;
      quotedMessageId: string | null;
      nonTextKind: string | null;
      media: InboundMedia | null;
      providerTranscript: string | null;
      adReferral: IncomingMessage['adReferral'];
      businessScopedUserId: string | null;
      parentBusinessScopedUserId: string | null;
      username: string | null;
    };

export function classifyEvent(
  event: IncomingMessage,
  ctx: RouterContext,
): ClassifiedEvent {
  if (isGroupJid(event.fromJid)) {
    return { kind: 'ignore', reason: 'group' };
  }
  if (isBroadcastJid(event.fromJid)) {
    return { kind: 'ignore', reason: 'broadcast' };
  }
  if (event.isFromMe || event.fromJid === ctx.agentWorkOwnJid) {
    return { kind: 'ignore', reason: 'self' };
  }
  if (event.fromJid === ctx.agentPersonalJid) {
    return {
      kind: 'command_channel',
      agentUserId: ctx.agentUserId,
      text: event.text,
      timestamp: event.timestamp,
      quotedMessageId: event.quotedMessageId ?? null,
      nonTextKind: event.nonTextKind ?? null,
      media: event.media ?? null,
      providerTranscript: event.providerTranscript ?? null,
    };
  }
  return {
    kind: 'buyer_message',
    agentUserId: ctx.agentUserId,
    buyerJid: event.fromJid,
    buyerName: event.fromName,
    text: event.text,
    timestamp: event.timestamp,
    providerMessageId: event.providerMessageId ?? null,
    quotedMessageId: event.quotedMessageId ?? null,
    nonTextKind: event.nonTextKind ?? null,
    media: event.media ?? null,
    providerTranscript: event.providerTranscript ?? null,
    adReferral: event.adReferral ?? null,
    businessScopedUserId: event.businessScopedUserId ?? null,
    parentBusinessScopedUserId: event.parentBusinessScopedUserId ?? null,
    username: event.username ?? null,
  };
}
