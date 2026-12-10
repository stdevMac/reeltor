import { describe, expect, it } from 'vitest';
import ptBRMessages from '../src/messages/pt-BR.json' with { type: 'json' };

/**
 * I18N-01: Portuguese invitation / team role UI must use the product
 * glossary (Gestor, Corretor, Equipe) and must not ship the banned terms
 * Gerente, Agente, Observador, or "Entrar no time".
 */
describe('pt-BR invitation terminology (I18N-01)', () => {
  const team = ptBRMessages.team;
  const notifications = ptBRMessages.notifications;

  it('role labels use Gestor / Corretor and never Gerente, Agente, Observador', () => {
    expect(team.members.roleManager).toBe('Gestor');
    expect(team.members.roleAgent).toBe('Corretor');
    expect(team.members.roleManager).not.toMatch(/Gerente/i);
    expect(team.members.roleAgent).not.toMatch(/Agente/i);
    expect(team.members.roleViewer).not.toMatch(/Observador/i);
    // Viewer copy is equipe-anchored (team-wide read-only), not Observador.
    expect(team.members.roleViewer.toLowerCase()).toMatch(/equipe|leitura/);
  });

  it('invitation and join UI prefer equipe over time and ban legacy terms', () => {
    const inviteSurfaces = [
      team.invite.title,
      team.invite.subtitle,
      team.invite.cta,
      team.invite.sent,
      team.invite.sentEmailed,
      team.invite.linkLabel,
      team.join.title,
      team.join.subtitle,
      team.join.accept,
      team.join.success,
      team.join.invalidBody,
      team.join.goToTeam,
      team.errors.invitation_not_found,
      team.errors.invitation_not_pending,
      team.errors.invitation_expired,
      team.errors.invitation_email_mismatch,
      team.errors.already_in_team,
      team.errors.owner_cannot_join,
    ].join('\n');

    expect(inviteSurfaces.toLowerCase()).toContain('equipe');
    expect(inviteSurfaces).not.toMatch(/Gerente|Agente|Observador|Entrar no time|\bno time\b/i);
    // "time" as Brazilian slang for team must not appear in invitation CTA/join.
    expect(inviteSurfaces).not.toMatch(/\btime\b/i);
  });

  it('read-only refusals stay on the glossary (equipe / gestor)', () => {
    // Every surface that tells a read-only member "this write did not happen"
    // says the same thing, so they must say it with the same words. Excluded on
    // purpose: team.errors.viewer_read_only is not a refusal aimed at the viewer
    // — it instructs a manager picking a reassignment target — and it carries a
    // pre-existing Gerente this branch does not own.
    const refusals = [
      ptBRMessages.interview.errorViewerReadOnly,
      ptBRMessages.settings.errors.viewerReadOnly,
      ptBRMessages.video.viewerReadOnly,
      ptBRMessages.photos.viewerReadOnly,
      ptBRMessages.inbox.compose.viewerReadOnly,
      ptBRMessages.listingsNew.error.viewer_read_only,
      ptBRMessages.bulkImport.errors.viewerReadOnly,
    ];
    for (const s of refusals) {
      expect(s).not.toMatch(/Gerente|\btime\b/i);
    }
    // The interview refusal names both the workspace and the role it sends the
    // member to, so it has to name them with the glossary's words. (Several
    // siblings name neither and simply say "seu papel é somente leitura".)
    expect(ptBRMessages.interview.errorViewerReadOnly).toMatch(/equipe/i);
    expect(ptBRMessages.interview.errorViewerReadOnly).toMatch(/gestor/i);
  });

  it('join / member-joined notification copy uses equipe, not time', () => {
    expect(team.join.success.toLowerCase()).toContain('equipe');
    expect(notifications.memberJoined.toLowerCase()).toContain('equipe');
    expect(notifications.memberLeft.toLowerCase()).toContain('equipe');
    for (const s of [
      team.join.success,
      notifications.memberJoined,
      notifications.memberLeft,
    ]) {
      expect(s).not.toMatch(/Gerente|Agente|Observador|\btime\b/i);
    }
  });
});
