/** Transports stand in for a wordless attachment with text like "[image]". */
const MEDIA_PLACEHOLDER_RE = /^\s*\[(?:document: .*|[^\]]*)\]\s*$/s;

export function isMediaPlaceholder(text: string): boolean {
  return MEDIA_PLACEHOLDER_RE.test(text);
}

interface StoredTurn {
  bodyText: string | null;
  aiMeta: unknown;
}

function metaText(row: StoredTurn, key: string): string {
  const value = (row.aiMeta as Record<string, unknown> | null)?.[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** What the buyer typed or said: never our placeholder or photo description. */
export function buyerOwnWords(row: StoredTurn): string {
  const typed =
    row.bodyText && !isMediaPlaceholder(row.bodyText) ? row.bodyText : '';
  return [typed, metaText(row, 'transcript')].filter(Boolean).join('\n');
}

/** A stored buyer message as the model should read it; null when empty. */
export function buyerTurnText(row: StoredTurn): string | null {
  const description = metaText(row, 'mediaDescription');
  return (
    [buyerOwnWords(row), description && `[attachment: ${description}]`]
      .filter(Boolean)
      .join('\n') ||
    row.bodyText ||
    null
  );
}
