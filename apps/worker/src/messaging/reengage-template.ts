export function resolveReengageTemplate(
  env: NodeJS.ProcessEnv = process.env,
): { name: string; language: string } | null {
  const name = (env.WA_REENGAGE_TEMPLATE_NAME || env.KAPSO_REENGAGE_TEMPLATE_NAME)?.trim();
  if (!name) return null;
  return {
    name,
    language: (env.WA_REENGAGE_TEMPLATE_LANG || env.KAPSO_REENGAGE_TEMPLATE_LANG)?.trim() || 'en',
  };
}
