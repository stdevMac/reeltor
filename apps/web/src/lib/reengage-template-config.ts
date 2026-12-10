/** True when buyer re-engage template env is configured (web-tier CTA gate). */
export function resolveReengageTemplateConfigured(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return Boolean(env.KAPSO_REENGAGE_TEMPLATE_NAME?.trim());
}
