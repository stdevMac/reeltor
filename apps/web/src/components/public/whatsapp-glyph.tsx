import { WhatsappLogo } from '@phosphor-icons/react/dist/ssr';

export function WhatsAppGlyph({ size = 18 }: { size?: number }) {
  return <WhatsappLogo size={size} weight="fill" className="shrink-0" aria-hidden="true" />;
}
