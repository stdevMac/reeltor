import { getMessages, type Locale } from '@reeltor/i18n';

/**
 * Fills the names in a catalog text that goes to a buyer. Values are inserted as
 * they are: an agent called "$& {brand}" stays that.
 */
export function fillNames(
  template: string,
  names: { agent: string; name?: string; brand?: string },
): string {
  const values: Record<string, string> = {
    agent: names.agent,
    name: names.name ?? '',
    // The worker keeps PRODUCT_NAME current; the web app passes its live setting.
    brand: names.brand?.trim() || process.env.PRODUCT_NAME?.trim() || 'Realtor',
  };
  return template.replace(/\{(agent|name|brand)\}/g, (_, key: string) => values[key]!);
}

/**
 * How the AI introduces itself on first contact. Naming it changes the wording
 * of the mandatory disclosure and never removes it.
 */
export function introduceAi(
  locale: Locale,
  input: {
    agentName: string;
    aiName?: string | null;
    brand?: string;
    /** No model: it can send facts and times, and answer nothing else. */
    automatic?: boolean;
  },
): string {
  const { firstContact } = getMessages(locale).ai;
  const name = input.aiName?.trim();
  const text = input.automatic
    ? firstContact.identifyAutomatic
    : name
      ? firstContact.identifyNamed
      : firstContact.identify;
  return fillNames(text, {
    agent: input.agentName,
    name,
    brand: input.brand,
  });
}
