import { describe, expect, it } from 'vitest';
import { FakeLlmClient } from '../../../packages/conversation/src/llm-client';
import {
  runMarketingCaptionCase,
  varsToCaptionInput,
} from '../src/marketing-provider';

describe('marketing caption provider', () => {
  it('maps promptfoo vars into the real caption input shape', () => {
    const input = varsToCaptionInput({
      lang: 'en-GB',
      template: 'open_house',
      addressPublic: 'Chelsea',
      beds: '2',
      baths: 2,
      amenities: 'terrace, lift',
      openHouseWhen: 'Saturday 11:00',
    });

    expect(input.stats).toEqual({ beds: 2, baths: 2, m2: undefined });
    expect(input.amenities).toEqual(['terrace', 'lift']);
    expect(input.templateInputs).toEqual({ openHouseWhen: 'Saturday 11:00' });
  });

  it('calls the real generator and returns parsed caption output', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        caption: 'Open house in Chelsea this Saturday. Message me to book a viewing.',
        hashtags: ['#Chelsea', '#Property'],
      }),
    );
    const out = await runMarketingCaptionCase(
      {
        lang: 'en-GB',
        template: 'open_house',
        addressPublic: 'Chelsea',
      },
      llm,
    );

    expect(out.result.meta?.fallback).toBe(false);
    expect(out.result.caption).toContain('Chelsea');
    expect(llm.calls[0]!.system).toContain('British English');
  });
});
