import { describe, expect, it } from 'vitest';
import {
  classifyResponse,
  GEMINI_RESPONSE_SCHEMA,
  MalformedLlmResponse,
  RESPONSE_JSON_SCHEMA,
  toGeminiSchema,
} from '../src/classify-response';

describe('classifyResponse', () => {
  it('parses a well-formed JSON response', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: 'Sí, sigue disponible.',
        confidence: 0.92,
        mustEscalate: false,
        escalationReason: null,
      }),
    );
    expect(parsed.answer).toBe('Sí, sigue disponible.');
    expect(parsed.confidence).toBe(0.92);
    expect(parsed.mustEscalate).toBe(false);
  });

  it('strips ```json ... ``` fences', () => {
    const wrapped = '```json\n{"answer":"hi","confidence":0.5,"mustEscalate":false,"escalationReason":null}\n```';
    expect(classifyResponse(wrapped).answer).toBe('hi');
  });

  it('throws MalformedLlmResponse for invalid JSON', () => {
    expect(() => classifyResponse('not json')).toThrow(MalformedLlmResponse);
  });

  it('throws on missing required fields', () => {
    expect(() => classifyResponse('{"answer":"hi"}')).toThrow(MalformedLlmResponse);
  });

  it('throws on out-of-range confidence', () => {
    expect(() =>
      classifyResponse(
        JSON.stringify({
          answer: 'x',
          confidence: 1.5,
          mustEscalate: false,
          escalationReason: null,
        }),
      ),
    ).toThrow(MalformedLlmResponse);
  });

  it('exposes the raw response on the error for diagnostics', () => {
    try {
      classifyResponse('garbage');
      throw new Error('should have thrown');
    } catch (err) {
      if (!(err instanceof MalformedLlmResponse)) throw err;
      expect(err.raw).toBe('garbage');
    }
  });

  it('accepts a null answer (escalation cases)', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: null,
        confidence: 0.1,
        mustEscalate: true,
        escalationReason: 'price negotiation',
      }),
    );
    expect(parsed.answer).toBeNull();
    expect(parsed.mustEscalate).toBe(true);
  });

  it('accepts legacy/non-schema escalationReason alias from no-schema providers', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: 'Sí, puedo compartirte el video oficial.',
        confidence: 0.99,
        mustEscalate: false,
        escalateReason: null,
        sendPhotos: false,
      }),
    );
    expect(parsed.escalationReason).toBeNull();
  });

  it('parses a complete leading JSON object with trailing provider junk', () => {
    const parsed = classifyResponse(
      '{"answer":"Dejame consultarlo con Caro.","confidence":0.99,"mustEscalate":true,"escalationReason":"negotiation","sendPhotos":false}\t\t  \u0000  padding',
    );
    expect(parsed.mustEscalate).toBe(true);
    expect(parsed.escalationReason).toBe('negotiation');
  });

  it('repairs a trailing missing object brace after a complete final field', () => {
    const parsed = classifyResponse(
      '{"answer":"Sí, se puede compartir el video oficial.","confidence":0.98,"mustEscalate":false,"escalationReason":null,"sendPhotos":false   \n\t   ',
    );
    expect(parsed.answer).toContain('video oficial');
    expect(parsed.mustEscalate).toBe(false);
  });
});

describe('GEMINI_RESPONSE_SCHEMA (AI-8)', () => {
  it('is a structurally valid object schema with all four required fields', () => {
    const schema = GEMINI_RESPONSE_SCHEMA as {
      type: string;
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(schema.type).toBe('object');
    expect(schema.properties.answer).toBeDefined();
    expect(schema.properties.confidence).toBeDefined();
    expect(schema.properties.mustEscalate).toBeDefined();
    expect(schema.properties.escalationReason).toBeDefined();
    expect(schema.required).toEqual(
      expect.arrayContaining([
        'answer',
        'confidence',
        'mustEscalate',
        'escalationReason',
      ]),
    );
  });

  it('a sample object matching the schema also passes the zod backstop', () => {
    const sample = {
      answer: 'Sí, disponible.',
      confidence: 0.9,
      mustEscalate: false,
      escalationReason: null,
    };
    // classifyResponse parses + zod-validates; same key set as the wire schema.
    expect(classifyResponse(JSON.stringify(sample)).answer).toBe('Sí, disponible.');
  });
});

describe('classifyResponse — sendPhotos (C2)', () => {
  it('parses sendPhotos:true from the JSON', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: 'Te paso un par de fotos',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: true,
      }),
    );
    expect(parsed.sendPhotos).toBe(true);
  });

  it('defaults sendPhotos to false when the key is absent (backward compat)', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: 'Sí, disponible.',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
      }),
    );
    expect(parsed.sendPhotos).toBe(false);
  });

  it('GEMINI_RESPONSE_SCHEMA has sendPhotos in both properties and required', () => {
    const schema = GEMINI_RESPONSE_SCHEMA as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(schema.properties.sendPhotos).toBeDefined();
    expect(schema.required).toContain('sendPhotos');
  });
});

describe('response schema single source of truth', () => {
  it('JSON Schema is strict-mode compatible', () => {
    expect(RESPONSE_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(RESPONSE_JSON_SCHEMA.required).toEqual([
      'answer', 'confidence', 'mustEscalate', 'escalationReason', 'sendPhotos', 'suggestedListings',
    ]);
    const props = RESPONSE_JSON_SCHEMA.properties as Record<string, { type: unknown } | undefined>;
    expect(props['answer']?.type).toEqual(['string', 'null']);
  });

  it('toGeminiSchema converts union-null to nullable and drops additionalProperties', () => {
    const g = toGeminiSchema(RESPONSE_JSON_SCHEMA);
    const props = g.properties as Record<string, Record<string, unknown>>;
    expect(props.answer).toEqual({ type: 'string', nullable: true });
    expect(props.confidence).toEqual({ type: 'number' });
    expect(g.additionalProperties).toBeUndefined();
    expect(g.type).toBe('object');
    expect(g.required).toEqual([
      'answer', 'confidence', 'mustEscalate', 'escalationReason', 'sendPhotos', 'suggestedListings',
    ]);
  });

  it('recurses into array items', () => {
    const g = toGeminiSchema({
      type: 'object',
      properties: { tags: { type: 'array', items: { type: ['string', 'null'] } } },
      additionalProperties: false,
    });
    const props = g.properties as Record<string, Record<string, unknown>>;
    expect(props.tags).toEqual({ type: 'array', items: { type: 'string', nullable: true } });
  });

  it('GEMINI_RESPONSE_SCHEMA is derived from the JSON Schema', () => {
    expect(GEMINI_RESPONSE_SCHEMA).toEqual(toGeminiSchema(RESPONSE_JSON_SCHEMA));
  });
});


describe('classifyResponse — suggestedListings (cw-v16)', () => {
  it('defaults suggestedListings to [] when the key is absent', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: 'x',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
      }),
    );
    expect(parsed.suggestedListings).toEqual([]);
  });

  it('parses suggestedListings indexes', () => {
    const parsed = classifyResponse(
      JSON.stringify({
        answer: 'Tengo uno en Palermo',
        confidence: 0.9,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
        suggestedListings: [1, 3],
      }),
    );
    expect(parsed.suggestedListings).toEqual([1, 3]);
  });
});
