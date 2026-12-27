export function resolveEscalationTemplate(
  env: NodeJS.ProcessEnv = process.env,
): { name: string; language: string } | null {
  const name = (env.WA_ESCALATION_TEMPLATE_NAME || env.KAPSO_ESCALATION_TEMPLATE_NAME)?.trim();
  if (!name) return null;
  return {
    name,
    language: (env.WA_ESCALATION_TEMPLATE_LANG || env.KAPSO_ESCALATION_TEMPLATE_LANG)?.trim() || 'en',
  };
}

/** Meta template body vars reject newlines/tabs and cap at 1024 chars. */
export const TEMPLATE_BODY_MAX = 1024;

export function flattenTemplateBodyParam(text: string): string {
  return text
    .replace(/[\n\r\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
    .slice(0, TEMPLATE_BODY_MAX);
}
