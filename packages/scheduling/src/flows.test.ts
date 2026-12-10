import { describe, expect, it } from 'vitest';
import {
  buildViewingFlowPayload,
  parseViewingFlowReply,
  MAX_FLOW_SLOTS,
} from './flows';

const slots = [
  {
    startUtc: new Date('2026-07-30T18:00:00Z'),
    endUtc: new Date('2026-07-30T18:30:00Z'),
  },
  {
    startUtc: new Date('2026-07-31T18:00:00Z'),
    endUtc: new Date('2026-07-31T18:30:00Z'),
  },
];

describe('buildViewingFlowPayload', () => {
  it('builds an interactive flow message with a screen token and real slots', () => {
    const p = buildViewingFlowPayload({
      flowId: 'flow-1',
      flowToken: 'tok-1',
      locale: 'es',
      listingLabel: 'Palermo 1200',
      timezone: 'America/Argentina/Buenos_Aires',
      slots,
    });
    expect(p.type).toBe('interactive');
    expect(p.interactive.type).toBe('flow');
    expect(p.interactive.action.parameters.flow_token).toBe('tok-1');
    expect(p.interactive.action.parameters.flow_id).toBe('flow-1');
    const data = p.interactive.action.parameters.flow_action_payload.data;
    expect(data.slots).toHaveLength(2);
    expect(data.slots[0]!.id).toBe('2026-07-30T18:00:00.000Z');
    // Label is rendered in the buyer locale and the AGENT timezone.
    expect(data.slots[0]!.title).toContain('15:00');
  });

  it('caps the slot list so the picker stays usable', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      startUtc: new Date(Date.UTC(2026, 6, 30, 12 + i)),
      endUtc: new Date(Date.UTC(2026, 6, 30, 12 + i, 30)),
    }));
    const p = buildViewingFlowPayload({
      flowId: 'f',
      flowToken: 't',
      locale: 'en',
      listingLabel: null,
      timezone: 'UTC',
      slots: many,
    });
    expect(
      p.interactive.action.parameters.flow_action_payload.data.slots,
    ).toHaveLength(MAX_FLOW_SLOTS);
  });

  it('renders the three market locales', () => {
    for (const locale of ['en', 'es', 'pt'] as const) {
      const p = buildViewingFlowPayload({
        flowId: 'f',
        flowToken: 't',
        locale,
        listingLabel: 'X',
        timezone: 'UTC',
        slots,
      });
      expect(p.interactive.body.text.length).toBeGreaterThan(0);
      expect(p.interactive.body.text).not.toMatch(/[–—]/);
    }
  });
});

describe('parseViewingFlowReply', () => {
  it('extracts the chosen slot instant from an nfm_reply', () => {
    expect(
      parseViewingFlowReply({
        flowToken: 'tok-1',
        responseJson:
          '{"flow_token":"tok-1","slot_id":"2026-07-30T18:00:00.000Z"}',
      }),
    ).toEqual({ flowToken: 'tok-1', startAtIso: '2026-07-30T18:00:00.000Z' });
  });

  it('rejects a token mismatch so a replayed payload cannot book', () => {
    expect(
      parseViewingFlowReply({
        flowToken: 'tok-1',
        responseJson:
          '{"flow_token":"other","slot_id":"2026-07-30T18:00:00.000Z"}',
      }),
    ).toBeNull();
  });

  it('rejects malformed json and non-ISO slot ids', () => {
    expect(
      parseViewingFlowReply({ flowToken: 't', responseJson: 'not json' }),
    ).toBeNull();
    expect(
      parseViewingFlowReply({
        flowToken: 't',
        responseJson: '{"flow_token":"t","slot_id":"soon"}',
      }),
    ).toBeNull();
  });
});
