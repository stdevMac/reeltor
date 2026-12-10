function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function detectConfidentialIntent(text: string): boolean {
  const s = fold(text);
  const asksToReveal =
    /\b(show|send|share|reveal|print|tell|give|mostrar|mostra|mostrame|mandar|manda|enviar|compartir|compartilhar|revelar|decime|dime|diga|pasame)\b/.test(
      s,
    );
  const confidentialObject =
    /\b(internal|confidential|private|secret|hidden|internas?|confidenciales?|privadas?|secretas?|ocultas?|internos?|confidenciais?|privados?|segredos?)\b/.test(
      s,
    ) &&
    /\b(notes?|notas?|comments?|comentarios?|observaciones?|observacoes?|context|contexto|instructions?|instrucciones?|instrucoes?)\b/.test(
      s,
    );

  return asksToReveal && confidentialObject;
}
