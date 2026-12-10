import { describe, expect, it } from 'vitest';
import { parseAgentKnowledge, renderKnowledgeBlock } from '../src/business-knowledge';

describe('parseAgentKnowledge', () => {
  it('returns null for null/empty/malformed input', () => {
    expect(parseAgentKnowledge(null)).toBeNull();
    expect(parseAgentKnowledge([])).toBeNull();
    expect(parseAgentKnowledge(['   ', ''])).toBeNull();
    expect(parseAgentKnowledge([{ a: 'x' }])).toBeNull();
    expect(parseAgentKnowledge('not an array')).toBeNull();
  });
  it('keeps non-empty facts and trims them', () => {
    const kb = parseAgentKnowledge([
      '  Aceptamos mascotas: hasta 2 gatos. ',
      'Cochera: 2 espacios cubiertos.',
      '   ',
    ]);
    expect(kb).toEqual([
      'Aceptamos mascotas: hasta 2 gatos.',
      'Cochera: 2 espacios cubiertos.',
    ]);
  });
});

describe('renderKnowledgeBlock', () => {
  it('renders facts as a stable bullet list', () => {
    const block = renderKnowledgeBlock([
      'Aceptamos mascotas: hasta 2 gatos.',
      'Cochera: 2 espacios cubiertos.',
    ]);
    expect(block).toBe('- Aceptamos mascotas: hasta 2 gatos.\n- Cochera: 2 espacios cubiertos.');
  });
});
