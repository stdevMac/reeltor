import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const LOCALES = ['en', 'es-AR', 'pt-BR'] as const;
const ROLE_KEYS = [
  'helpManager',
  'helpAgent',
  'helpViewer',
  'helpOwner',
  'ownerOnlyManagers',
  'agentToViewerImpact',
  'roleChanged',
] as const;

function teamMessages(locale: string) {
  // From apps/web → packages/i18n messages (workspace sibling).
  const path = join(
    __dirname,
    '../../../../../../../../packages/i18n/src/messages',
    `${locale}.json`,
  );
  return JSON.parse(readFileSync(path, 'utf8')).team as {
    roles: Record<string, string>;
    errors: Record<string, string>;
    invite: Record<string, string>;
  };
}

describe('team role i18n (ROLE-01)', () => {
  it.each(LOCALES)('%s exposes complete role capability copy', (locale) => {
    const roles = teamMessages(locale).roles;
    for (const key of ROLE_KEYS) {
      expect(roles[key], `${locale}.team.roles.${key}`).toEqual(
        expect.stringMatching(/\S/),
      );
    }
  });

  it('en Viewer copy states team-wide read-only access', () => {
    const viewer = teamMessages('en').roles.helpViewer;
    expect(viewer).toMatch(/read all team work/i);
    expect(viewer).toMatch(/cannot make changes/i);
  });

  it('en owner-only Manager messaging matches server policy', () => {
    expect(teamMessages('en').roles.ownerOnlyManagers).toMatch(
      /only the team owner can invite or promote managers/i,
    );
  });

  it('en helpManager states cannot invite or promote other Managers (not cannot manage at all)', () => {
    const help = teamMessages('en').roles.helpManager;
    expect(help).toMatch(/cannot invite or promote other managers/i);
    // Managers still manage Agents/Viewers/caps/reassignment — do not overclaim.
    expect(help).not.toMatch(/cannot manage (billing|members|the team)/i);
  });

  it.each(LOCALES)('%s helpManager denies only Manager invite/promote', (locale) => {
    const help = teamMessages(locale).roles.helpManager.toLowerCase();
    if (locale === 'en') {
      expect(help).toMatch(/cannot invite or promote other managers/);
    } else if (locale === 'es-AR') {
      expect(help).toMatch(/no puede invitar ni promover otros managers/);
    } else {
      expect(help).toMatch(/não pode convidar nem promover outros gestores/);
    }
  });

  it.each(LOCALES)(
    '%s exposes workspace_mutation_in_progress with wait/retry-only guidance',
    (locale) => {
      const msg = teamMessages(locale).errors.workspace_mutation_in_progress;
      expect(msg, `${locale}.team.errors.workspace_mutation_in_progress`).toEqual(
        expect.stringMatching(/\S/),
      );
      if (locale === 'en') {
        expect(msg).toMatch(/wait/i);
        expect(msg).toMatch(/try again/i);
        expect(msg).not.toMatch(/reassign|deactivate/i);
      } else if (locale === 'es-AR') {
        expect(msg).toMatch(/esperá/i);
        expect(msg).toMatch(/intentá.*de nuevo/i);
        expect(msg).not.toMatch(/reasign|desactiv/i);
      } else {
        expect(msg).toMatch(/espere/i);
        expect(msg).toMatch(/tente novamente/i);
        expect(msg).not.toMatch(/reatribu|desativ/i);
      }
    },
  );

  it.each(LOCALES)('%s uses role-neutral invitation card copy', (locale) => {
    const invite = teamMessages(locale).invite;
    expect(invite.title).toEqual(expect.stringMatching(/\S/));
    expect(invite.subtitle).toEqual(expect.stringMatching(/\S/));
    expect(`${invite.title} ${invite.subtitle}`).not.toMatch(
      /\bagents?\b|\bagentes?\b|\bcorretores?\b/i,
    );
    if (locale === 'en') {
      expect(invite.title).toMatch(/team member/i);
      expect(invite.subtitle).toMatch(/team members/i);
    } else if (locale === 'es-AR') {
      expect(invite.title).toMatch(/persona.*equipo/i);
      expect(invite.subtitle).toMatch(/personas.*equipo/i);
    } else {
      expect(invite.title).toMatch(/membro.*equipe/i);
      expect(invite.subtitle).toMatch(/membros.*equipe/i);
    }
  });
});
