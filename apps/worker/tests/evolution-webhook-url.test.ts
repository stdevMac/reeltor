import { describe, expect, it } from 'vitest';
import { evolutionWebhookUrl } from '../src/messaging/evolution-webhook-url';

const PATH = '/api/whatsapp/evolution/webhook';
const base = { internalWebUrl: 'http://web:3000', publicOrigin: 'https://localhost' };

describe('evolutionWebhookUrl', () => {
  it('sends the bundled sidecar to web over the Docker network', () => {
    expect(evolutionWebhookUrl({ ...base, evolutionApiUrl: 'http://evolution:8080' })).toBe(
      `http://web:3000${PATH}`,
    );
  });

  it.each(['https://evo.example.com', 'http://203.0.113.7:8080', 'http://localhost:8080'])(
    'keeps the public address for a server elsewhere (%s)',
    (evolutionApiUrl) => {
      const publicOrigin = 'https://homes.example.com';
      expect(evolutionWebhookUrl({ ...base, publicOrigin, evolutionApiUrl })).toBe(
        `${publicOrigin}${PATH}`,
      );
    },
  );

  it('uses the public address when no internal one is configured', () => {
    const args = { evolutionApiUrl: 'http://evolution:8080', internalWebUrl: undefined };
    expect(evolutionWebhookUrl({ ...args, publicOrigin: 'https://a.example' })).toBe(
      `https://a.example${PATH}`,
    );
    expect(evolutionWebhookUrl({ ...args, publicOrigin: '' })).toBeUndefined();
  });
});
