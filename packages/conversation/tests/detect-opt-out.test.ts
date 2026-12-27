import { describe, it, expect } from 'vitest';
import { detectOptOut } from '../src/detect-opt-out';

describe('detectOptOut', () => {
  it('detects English STOP as a standalone word', () => {
    expect(detectOptOut('STOP')).toBe(true);
    expect(detectOptOut('stop')).toBe(true);
    expect(detectOptOut('  STOP  ')).toBe(true);
    expect(detectOptOut('Please STOP messaging me')).toBe(true);
  });

  it('detects English unsubscribe variants', () => {
    expect(detectOptOut('unsubscribe')).toBe(true);
    expect(detectOptOut('UNSUBSCRIBE me from this')).toBe(true);
    expect(detectOptOut("don't contact me again")).toBe(true);
  });

  it('detects Spanish opt-out variants (BAJA, PARAR, NO MOLESTAR)', () => {
    expect(detectOptOut('BAJA')).toBe(true);
    expect(detectOptOut('baja por favor')).toBe(true);
    expect(detectOptOut('PARAR')).toBe(true);
    expect(detectOptOut('no me contactes mas')).toBe(true);
    expect(detectOptOut('no quiero recibir mas mensajes')).toBe(true);
  });

  it('detects Portuguese opt-out variants (SAIR, PARAR, NÃO CONTATE)', () => {
    expect(detectOptOut('SAIR')).toBe(true);
    expect(detectOptOut('sair da lista')).toBe(true);
    expect(detectOptOut('PARAR')).toBe(true);
    expect(detectOptOut('não me contate mais')).toBe(true);
    expect(detectOptOut('cancelar')).toBe(true);
  });

  it('does NOT trigger on substring matches inside unrelated words', () => {
    // "Stopping" should NOT trigger by itself (not an opt-out, just describes action)
    // but "STOP" prefix in "STOPPING" should not be flagged either, since
    // opt-out should be word-boundary matched.
    expect(detectOptOut('the elevator stopped at the lobby')).toBe(false);
    expect(detectOptOut('I work in finance')).toBe(false);
    expect(detectOptOut('quería preguntar sobre el departamento')).toBe(false);
    expect(detectOptOut('quero saber mais detalhes')).toBe(false);
  });

  it('handles empty / whitespace input', () => {
    expect(detectOptOut('')).toBe(false);
    expect(detectOptOut('   ')).toBe(false);
  });

  // PRECISION: an ambiguous verb used in a normal sentence is NOT an opt-out.
  // Dropping these threads irreversibly loses a hot lead — worse for the business
  // than missing a terse opt-out (which the buyer can repeat).
  it('does NOT opt out when an ambiguous verb is used conversationally', () => {
    // "stop by" = a visit request, not STOP
    expect(detectOptOut('can you stop by tomorrow?')).toBe(false);
    expect(detectOptOut("I'd love to stop by this weekend")).toBe(false);
    // "cancel my viewing" = reschedule an appointment, not opt out of messaging
    expect(detectOptOut('cancel my viewing')).toBe(false);
    expect(detectOptOut('can we cancel the showing?')).toBe(false);
    // "planta baja" = ground floor (extremely common in AR listings), not "baja"
    expect(detectOptOut('está en planta baja?')).toBe(false);
    expect(detectOptOut('el depto está en planta baja')).toBe(false);
    // "parar a las 3" = stop by at 3, not PARAR
    expect(detectOptOut('parar a las 3')).toBe(false);
  });

  // RECALL: real opt-outs (terse tokens, leading "baja", and multi-word intents)
  // must still be honored after the precision tightening.
  it('still opts out on terse tokens and genuine opt-out phrases', () => {
    expect(detectOptOut('stop')).toBe(true);
    expect(detectOptOut('stop please')).toBe(true);
    expect(detectOptOut('cancel')).toBe(true);
    expect(detectOptOut('baja')).toBe(true);
    expect(detectOptOut('baja por favor')).toBe(true);
    expect(detectOptOut('quiero darme de baja')).toBe(true);
    expect(detectOptOut('stop sending me messages')).toBe(true);
    expect(detectOptOut('please take me off your list')).toBe(true);
    expect(detectOptOut('me descadastre da lista')).toBe(true);
  });

  // PRECISION (viewing collocation): a 2-word "cancel/cancelar/sair <viewing-noun>"
  // is a viewing-management request, NOT an opt-out. Falsely opting these out
  // irreversibly drops the lead. These are exactly ≤ 2 words, so without the
  // viewing-noun guard they'd trip the cancel-family shortTokens.
  it('does NOT opt out on a 2-word "cancel <viewing>" collocation', () => {
    expect(detectOptOut('cancel viewing')).toBe(false);
    expect(detectOptOut('cancel tour')).toBe(false);
    expect(detectOptOut('cancel showing')).toBe(false);
    expect(detectOptOut('cancelar visita')).toBe(false);
    expect(detectOptOut('cancelar cita')).toBe(false);
    expect(detectOptOut('cancelar agenda')).toBe(false);
    expect(detectOptOut('sair visita')).toBe(false);
  });

  // RECALL must survive the viewing-noun guard: cancel-family tokens WITHOUT a
  // viewing noun are still opt-outs.
  it('still opts out on cancel-family tokens with no viewing noun', () => {
    expect(detectOptOut('cancel')).toBe(true);
    expect(detectOptOut('cancel please')).toBe(true);
    expect(detectOptOut('cancelar')).toBe(true);
    expect(detectOptOut('cancelar por favor')).toBe(true);
    expect(detectOptOut('sair')).toBe(true);
  });

  // PRECISION (courtesy stripper): stripping a trailing "please"/"por favor"
  // must NOT broaden the ≤2-word gate to arbitrary 2-content-word messages.
  // A 3-word "<cancel-family> <noun> <courtesy>" is NOT a terse opt-out.
  it('does NOT opt out on a content-word phrase that only becomes terse after courtesy-stripping', () => {
    expect(detectOptOut('parar trabajo please')).toBe(false);
    expect(detectOptOut('stop work please')).toBe(false);
    expect(detectOptOut('cancelar reunion please')).toBe(false);
    expect(detectOptOut('cancelar reunión por favor')).toBe(false);
  });

  // CV-a (H1): leading "baja" is the bare AR-Spanish imperative of "bajar"
  // ("lower it"), so a NEGOTIATION opener that starts with "baja" must NOT be
  // treated as an opt-out. The startToken is the hottest possible false-positive
  // (a buyer trying to negotiate gets silently, irreversibly opted out). Gate it
  // by the same ≤2-word terseness used for shortTokens.
  it('does NOT opt out on a "baja"-leading price/commission negotiation opener (CV-a/H1)', () => {
    expect(detectOptOut('baja el precio')).toBe(false);
    expect(detectOptOut('baja el precio?')).toBe(false);
    expect(detectOptOut('baja la comisión')).toBe(false);
    expect(detectOptOut('baja la comision')).toBe(false);
    expect(detectOptOut('bajá un poco')).toBe(false);
    expect(detectOptOut('baja un poco el precio')).toBe(false);
    expect(detectOptOut('baja algo el precio')).toBe(false);
  });

  // D3: bare 2-word "baja <price/commission/offer noun>" negotiation openers
  // WITHOUT the article ("baja precio", "baja comisión", "bajá algo", "baja
  // oferta") are exactly 2 words, so the terseness gate previously let the
  // leading-"baja" startToken fire and irreversibly dropped the hottest lead.
  // These must NOT be opt-outs.
  it('does NOT opt out on a bare 2-word "baja <price/commission/offer>" opener (D3)', () => {
    expect(detectOptOut('baja precio')).toBe(false);
    expect(detectOptOut('baja comision')).toBe(false);
    expect(detectOptOut('baja comisión')).toBe(false);
    expect(detectOptOut('baja algo')).toBe(false);
    expect(detectOptOut('bajá algo')).toBe(false);
    expect(detectOptOut('baja oferta')).toBe(false);
  });

  // CV-a (H1) RECALL: the bare terse "baja" reply and the explicit "de baja"
  // phrases are still genuine opt-outs and must survive the terseness gate.
  it('still opts out on a terse bare "baja" and the "de baja" phrases (CV-a/H1)', () => {
    expect(detectOptOut('baja')).toBe(true);
    expect(detectOptOut('BAJA')).toBe(true);
    expect(detectOptOut('baja por favor')).toBe(true);
    expect(detectOptOut('de baja')).toBe(true);
    expect(detectOptOut('darme de baja')).toBe(true);
    expect(detectOptOut('quiero darme de baja')).toBe(true);
  });
});

describe('pt "não quero mais"', () => {
  it('does not opt out a buyer who is stating search criteria', () => {
    expect(detectOptOut('Não quero mais de 2 quartos')).toBe(false);
    expect(detectOptOut('não quero mais que 500 mil')).toBe(false);
  });
  it('still honours the opt-out', () => {
    expect(detectOptOut('Não quero mais')).toBe(true);
    expect(detectOptOut('não quero mais, obrigado')).toBe(true);
    expect(detectOptOut('Não quero mais receber mensagens')).toBe(true);
    expect(detectOptOut('não quero mais mensagens')).toBe(true);
  });
});
