import { describe, expect, it } from 'vitest';
import { extractLeadPreferences, mergePreferences } from '../src/extract-lead';
import { FakeLlmClient } from '../src/llm-client';

function packed(json: object): string {
  return JSON.stringify({
    budgetMinUsd: null,
    budgetMaxUsd: null,
    budgetCurrency: null,
    budgetNativeMin: null,
    budgetNativeMax: null,
    beds: null,
    baths: null,
    neighborhoods: [] as string[],
    timeline: null,
    financing: null,
    languages: [] as string[],
    notes: null,
    ...json,
  });
}

describe('extractLeadPreferences', () => {
  it('returns soft + empty preferences on empty history (no LLM call)', async () => {
    const llm = new FakeLlmClient(['ignored']);
    const out = await extractLeadPreferences({
      history: [],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('soft');
    expect(out.preferences).toEqual({});
    expect(llm.calls).toHaveLength(0);
  });

  it('extracts ES preferences and marks qualified at ≥ 2 signals', async () => {
    const llm = new FakeLlmClient(
      packed({
        budgetMaxUsd: 280_000,
        beds: 2,
        neighborhoods: ['Recoleta', 'Palermo'],
        languages: ['es-AR'],
      }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'busco 2 ambientes hasta 280k en Recoleta o Palermo' },
        { who: 'buyer', text: 'confirmo, 280k es mi techo' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.preferences.budgetMaxUsd).toBe(280_000);
    expect(out.preferences.beds).toBe(2);
    expect(out.preferences.neighborhoods).toEqual(['Recoleta', 'Palermo']);
    expect(out.state).toBe('qualified');
  });

  it('stays soft when only one signal is present', async () => {
    const llm = new FakeLlmClient(
      packed({ neighborhoods: ['Pinheiros'] }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'algo em Pinheiros?' },
        { who: 'buyer', text: 'pode ser' },
      ],
      buyerLocale: 'pt',
      llm,
    });
    expect(out.preferences.neighborhoods).toEqual(['Pinheiros']);
    expect(out.state).toBe('soft');
  });

  it('omits empty arrays + null fields from preferences', async () => {
    const llm = new FakeLlmClient(packed({ beds: 3 }));
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: '3 quartos' },
        { who: 'buyer', text: 'isso mesmo' },
      ],
      buyerLocale: 'pt',
      llm,
    });
    expect(out.preferences).toEqual({ beds: 3 });
  });

  it('strips ```json fences from LLM output', async () => {
    const llm = new FakeLlmClient(
      ['```json\n' + packed({ beds: 2, neighborhoods: ['Recoleta'] }) + '\n```'],
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'dos ambientes en Recoleta' },
        { who: 'buyer', text: 'sí, en Recoleta' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.preferences.beds).toBe(2);
    expect(out.preferences.neighborhoods).toEqual(['Recoleta']);
  });

  it('throws MalformedLlmResponse on garbage', async () => {
    const llm = new FakeLlmClient(['not json']);
    await expect(
      extractLeadPreferences({
        history: [
          { who: 'buyer', text: 'hi' },
          { who: 'buyer', text: 'there' },
        ],
        buyerLocale: 'en',
        llm,
      }),
    ).rejects.toThrow(/invalid JSON|schema mismatch/);
  });

  it('LE-5: budget alone (2 pts) does not qualify without a second signal', async () => {
    const llm = new FakeLlmClient(packed({ budgetMaxUsd: 280_000, budgetCurrency: 'USD', budgetNativeMax: 280_000 }));
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'hola' },
        { who: 'buyer', text: 'tengo 280k' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('soft');
  });

  it('LE-5: budget + neighborhood qualifies (2+1=3 >= threshold)', async () => {
    const llm = new FakeLlmClient(
      packed({ budgetMaxUsd: 280_000, budgetCurrency: 'USD', budgetNativeMax: 280_000, neighborhoods: ['Recoleta'] }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'busco en Recoleta' },
        { who: 'buyer', text: 'hasta 280k' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('qualified');
  });

  it('LE-5: two non-budget single-point signals (beds+neighborhood=2) stay soft under threshold 3', async () => {
    // Regression pin for the reweight: beds (1pt) + neighborhood (1pt) = 2.
    // Under the OLD regime (QUALIFIED_THRESHOLD=2) this qualified; under the
    // NEW regime (threshold 3) it must stay soft. No budget signal is present,
    // so this also pins the budget weight independently of the threshold.
    const llm = new FakeLlmClient(
      packed({ beds: 2, neighborhoods: ['Recoleta'] }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'busco 2 ambientes en Recoleta' },
        { who: 'buyer', text: 'sí, en Recoleta' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.preferences.beds).toBe(2);
    expect(out.preferences.neighborhoods).toEqual(['Recoleta']);
    expect(out.state).toBe('soft');
  });

  it('LE-5: three non-budget single-point signals (beds+neighborhood+timeline=3) qualify at threshold 3', async () => {
    // Companion to the soft case above: adding one more single-point signal
    // crosses the threshold. Pins the threshold boundary at exactly 3.
    const llm = new FakeLlmClient(
      packed({ beds: 2, neighborhoods: ['Recoleta'], timeline: '3 meses' }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'busco 2 ambientes en Recoleta' },
        { who: 'buyer', text: 'me mudo en 3 meses' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('qualified');
  });

  it('LE-5: budget alone weighs 2 — exactly one short of threshold 3', async () => {
    // Pins the budget weight at 2 (not 1, not 3). If budget reverted to 1pt,
    // the budget+neighborhood test would drop to 2 and fail; if budget were
    // 3pts, this test would wrongly qualify. With weight 2 it stays soft.
    const llm = new FakeLlmClient(
      packed({ budgetMaxUsd: 280_000, budgetCurrency: 'USD', budgetNativeMax: 280_000 }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'tengo hasta 280k' },
        { who: 'buyer', text: 'es mi techo' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('soft');
  });

  it('LE-5: pure-noise all-null response stays soft', async () => {
    const llm = new FakeLlmClient(packed({}));
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'hola' },
        { who: 'buyer', text: 'gracias' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('soft');
    expect(out.preferences).toEqual({});
  });

  it('LE-5: fewer than 2 buyer messages skips LLM call and returns soft', async () => {
    const llm = new FakeLlmClient(packed({ beds: 2, neighborhoods: ['Recoleta'] }));
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'busco 2 ambientes en Recoleta hasta 280k' },
        { who: 'ai', text: '¿algo más?' },
        { who: 'ai', text: '¿presupuesto?' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.state).toBe('soft');
    expect(out.preferences).toEqual({});
    expect(llm.calls).toHaveLength(0);
  });

  it('LE-3: ARS budget is captured in native fields, not nulled', async () => {
    const llm = new FakeLlmClient(
      packed({
        budgetCurrency: 'ARS',
        budgetNativeMin: 50_000_000,
        budgetNativeMax: 80_000_000,
        beds: 2,
      }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'busco 2 ambientes, 50 a 80 millones de pesos' },
        { who: 'buyer', text: 'en Caballito' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.preferences.budgetCurrency).toBe('ARS');
    expect(out.preferences.budgetNativeMin).toBe(50_000_000);
    expect(out.preferences.budgetNativeMax).toBe(80_000_000);
    expect(out.preferences.budgetMinUsd).toBeUndefined();
    expect(out.preferences.budgetMaxUsd).toBeUndefined();
    expect(out.state).toBe('qualified');
  });

  it('LE-3: BRL budget counts as a signal toward qualified', async () => {
    const llm = new FakeLlmClient(
      packed({
        budgetCurrency: 'BRL',
        budgetNativeMax: 800_000,
        neighborhoods: ['Pinheiros'],
      }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'algo em Pinheiros' },
        { who: 'buyer', text: 'até 800 mil reais' },
      ],
      buyerLocale: 'pt',
      llm,
    });
    expect(out.preferences.budgetCurrency).toBe('BRL');
    expect(out.preferences.budgetNativeMax).toBe(800_000);
    expect(out.state).toBe('qualified');
  });

  it('LE-3: USD budget populates both usd and native fields', async () => {
    const llm = new FakeLlmClient(
      packed({
        budgetCurrency: 'USD',
        budgetNativeMax: 280_000,
        budgetMaxUsd: 280_000,
        beds: 2,
      }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'two bedrooms' },
        { who: 'buyer', text: 'up to 280k usd' },
      ],
      buyerLocale: 'en',
      llm,
    });
    expect(out.preferences.budgetCurrency).toBe('USD');
    expect(out.preferences.budgetMaxUsd).toBe(280_000);
    expect(out.preferences.budgetNativeMax).toBe(280_000);
  });

  it('LE-3: lowercase currency code is normalized to uppercase', async () => {
    const llm = new FakeLlmClient(
      packed({ budgetCurrency: 'ars', budgetNativeMax: 60_000_000, beds: 1 }),
    );
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'un ambiente' },
        { who: 'buyer', text: '60 palos' },
      ],
      buyerLocale: 'es',
      llm,
    });
    expect(out.preferences.budgetCurrency).toBe('ARS');
  });
});

describe('mergePreferences', () => {
  it('leaves a budget the agent corrected alone', () => {
    const existing = { budgetCurrency: 'USD', budgetMaxUsd: 90_000, budgetSetByAgent: true };
    expect(
      mergePreferences(existing, { beds: 2, budgetCurrency: 'MXN', budgetNativeMax: 90_000 }),
    ).toEqual({ ...existing, beds: 2 });
  });

  it('leaves what else the agent corrected alone', () => {
    const existing = { beds: 3, neighborhoods: ['Belgrano'], agentSetFields: ['beds', 'neighborhoods', 'state'] };
    expect(
      mergePreferences(existing, { beds: 2, baths: 1, neighborhoods: ['Palermo'] }),
    ).toEqual({ ...existing, baths: 1 });
  });

  it('LE-2: incoming null never overwrites an existing known value', () => {
    const out = mergePreferences(
      { beds: 3, budgetMaxUsd: 200_000 },
      { neighborhoods: ['Palermo'] },
    );
    expect(out).toEqual({
      beds: 3,
      budgetMaxUsd: 200_000,
      neighborhoods: ['Palermo'],
    });
  });

  it('LE-2: neighborhoods array is unioned, not replaced (deduped)', () => {
    const out = mergePreferences(
      { neighborhoods: ['Recoleta'] },
      { neighborhoods: ['Palermo', 'Recoleta'] },
    );
    expect(out.neighborhoods).toEqual(['Recoleta', 'Palermo']);
  });

  it('LE-2: first-ever extraction (empty existing) returns incoming', () => {
    const out = mergePreferences({}, { beds: 2, neighborhoods: ['Caballito'] });
    expect(out).toEqual({ beds: 2, neighborhoods: ['Caballito'] });
  });

  it('LE-2: incoming scalar overwrites existing when present', () => {
    const out = mergePreferences({ beds: 1 }, { beds: 3, baths: 2 });
    expect(out).toEqual({ beds: 3, baths: 2 });
  });

  it('LE-2: native budget fields are merged like USD fields', () => {
    const out = mergePreferences(
      { budgetCurrency: 'ARS', budgetNativeMax: 80_000_000 },
      { beds: 2 },
    );
    expect(out.budgetCurrency).toBe('ARS');
    expect(out.budgetNativeMax).toBe(80_000_000);
    expect(out.beds).toBe(2);
  });

  it('LE-2: agentNotes is preserved from existing and never set from incoming', () => {
    const out = mergePreferences(
      { agentNotes: 'call after 6pm' },
      { agentNotes: 'LLM should never write this', beds: 2 },
    );
    expect(out.agentNotes).toBe('call after 6pm');
    expect(out.beds).toBe(2);
  });
});

// ──────────────────────────────────────────────────────────────────────
// Rental qualification extraction
// ──────────────────────────────────────────────────────────────────────

const twoBuyerTurnsFixture = [
  { who: 'buyer' as const, text: 'somos 2 estudiantes, podemos demostrar ingresos' },
  { who: 'ai' as const, text: 'Gracias por el dato, ¿qué garantía pueden presentar?' },
  { who: 'buyer' as const, text: 'tenemos seguro de caución, ganamos el triple del alquiler' },
];

describe('rentalQualification extraction', () => {
  const decision = JSON.stringify({
    budgetMinUsd: null, budgetMaxUsd: null, budgetCurrency: 'ARS',
    budgetNativeMin: null, budgetNativeMax: 800000,
    beds: 2, baths: null, neighborhoods: ['Recoleta'], timeline: null,
    financing: null, languages: ['es-AR'], notes: null,
    incomeCoverageClaimed: 3, guaranteesAvailable: ['seguro_caucion'],
    occupants: '2 estudiantes', qualificationNotes: 'padres garantes en Córdoba',
  });

  it('folds qualification fields into preferences.rentalQualification', async () => {
    const out = await extractLeadPreferences({
      history: twoBuyerTurnsFixture, buyerLocale: 'es',
      llm: new FakeLlmClient([decision]),
    });
    expect(out.preferences.rentalQualification).toEqual({
      incomeCoverageClaimed: 3,
      guaranteesAvailable: ['seguro_caucion'],
      occupants: '2 estudiantes',
      notes: 'padres garantes en Córdoba',
    });
  });

  it('qualification counts one signal toward qualified', async () => {
    const d = JSON.parse(decision);
    d.neighborhoods = [];
    const out = await extractLeadPreferences({
      history: twoBuyerTurnsFixture, buyerLocale: 'es',
      llm: new FakeLlmClient([JSON.stringify(d)]),
    });
    expect(out.state).toBe('qualified');
  });

  it('mergePreferences deep-merges qualification (union arrays, keep scalars)', () => {
    const merged = mergePreferences(
      { rentalQualification: { guaranteesAvailable: ['finaer'], occupants: '2 estudiantes' } },
      { rentalQualification: { guaranteesAvailable: ['seguro_caucion'], incomeCoverageClaimed: 3 } },
    );
    expect(merged.rentalQualification).toEqual({
      guaranteesAvailable: ['finaer', 'seguro_caucion'],
      occupants: '2 estudiantes',
      incomeCoverageClaimed: 3,
    });
  });

  it('absent qualification fields leave preferences untouched (backward compat)', async () => {
    const legacy = JSON.stringify({
      budgetMinUsd: null, budgetMaxUsd: null, budgetCurrency: null,
      budgetNativeMin: null, budgetNativeMax: null, beds: null, baths: null,
      neighborhoods: [], timeline: null, financing: null, languages: [], notes: null,
    });
    const out = await extractLeadPreferences({
      history: twoBuyerTurnsFixture, buyerLocale: 'es',
      llm: new FakeLlmClient([legacy]),
    });
    expect(out.preferences.rentalQualification).toBeUndefined();
  });
});

describe('tolerant extraction schema', () => {
  it('keeps the extracted facts when the model answers null lists, drops keys or returns half baths', async () => {
    const out = await extractLeadPreferences({
      history: [
        { who: 'buyer', text: 'I need 3 beds and 2.5 baths' },
        { who: 'buyer', text: 'up to 500k' },
      ],
      buyerLocale: 'en',
      llm: new FakeLlmClient(
        JSON.stringify({
          budgetMaxUsd: 500_000,
          beds: 3,
          baths: 2.5,
          neighborhoods: null,
          languages: null,
          guaranteesAvailable: null,
        }),
      ),
    });
    expect(out.state).toBe('qualified');
    expect(out.preferences).toMatchObject({
      budgetMaxUsd: 500_000,
      beds: 3,
      baths: 2.5,
    });
  });
});
