import { describe, it, expect } from 'vitest';
import en from '@reeltor/i18n/messages/en.json';

describe('settings knowledge i18n', () => {
  it('exposes the knowledge tab + cap strings', () => {
    expect((en as any).settings.tabs.conocimiento).toBeTruthy();
    expect((en as any).settings.knowledge.title).toBeTruthy();
    expect((en as any).settings.knowledge.capHint).toContain('{count}');
    expect((en as any).settings.errors.knowledgeTooMany).toBeTruthy();
  });
});
