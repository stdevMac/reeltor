import type { LeadEventRow } from '@reeltor/db';

type Translate = (key: string, values?: Record<string, string>) => string;

/**
 * What a timeline entry says, in the reader's language. Entries the app writes
 * by itself store codes or English text, so only notes and stage reasons show
 * their own words.
 */
export function leadEventText(
  event: Pick<LeadEventRow, 'kind' | 'body' | 'data' | 'source'>,
  t: Translate,
  names: Map<string, string>,
): string | null {
  const data = (event.data ?? {}) as Record<string, unknown>;
  const say = (key: string, values?: Record<string, string>) =>
    t(`timelineEvent.${key}`, values);
  switch (event.kind) {
    case 'stage_change': {
      const moved = say('stage', {
        from: t(`stage.${String(data.from)}`),
        to: t(`stage.${String(data.to)}`),
      });
      if (event.source === 'system') return moved;
      return event.body ? `${moved}. ${event.body}` : moved;
    }
    case 'assignment': {
      if (data.escalated) return say('unclaimed');
      if (data.claimed) return say('claimed');
      const name = names.get(String(data.toUserId));
      if (data.skipped) return say('notAssigned', { name: name ?? '?' });
      return name ? say('assignedTo', { name }) : say('assigned');
    }
    case 'import':
      return say(data.updatedExisting ? 'importUpdated' : 'imported');
    case 'merge':
      return say(data.role === 'merged' ? 'mergedAway' : 'merged');
    case 'dormant':
      return say('dormant');
    case 'woken':
      return say('woken');
    default:
      return event.body;
  }
}
