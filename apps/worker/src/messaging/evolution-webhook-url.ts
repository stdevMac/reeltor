const WEBHOOK_PATH = '/api/whatsapp/evolution/webhook';

/**
 * Where Evolution API should deliver events. The bundled sidecar shares a Docker
 * network with web, and it often cannot open the public address: `localhost` is
 * itself, and it does not trust Caddy's internal certificate. A container name
 * has no dots, so an Evolution server hosted elsewhere keeps the public URL.
 */
export function evolutionWebhookUrl(args: {
  evolutionApiUrl: string;
  internalWebUrl: string | undefined;
  publicOrigin: string;
}): string | undefined {
  const internal = args.internalWebUrl?.trim().replace(/\/+$/, '');
  const onSameNetwork =
    URL.canParse(args.evolutionApiUrl) &&
    !/[.:]|^localhost$/.test(new URL(args.evolutionApiUrl).hostname);
  const origin = internal && onSameNetwork ? internal : args.publicOrigin;
  return origin ? `${origin}${WEBHOOK_PATH}` : undefined;
}
