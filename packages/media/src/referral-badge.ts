import satori from 'satori';
import sharp from 'sharp';
import * as QRCode from 'qrcode';
import { loadOverlayFonts } from './fonts';

// Fixed Realtor brand palette — the badge carries NO agent palette context.
const BADGE = {
  width: 1080,
  height: 1350,
  background: '#12121c', // opaque — nothing shows through
  card: '#ffffff',
  accent: '#FFD580',
  text: '#ffffff',
  muted: '#b8b8c4',
} as const;

export interface ReferralBadgeInput {
  code: string;
  referralUrl: string;
  rewardLine: string;
  tagline: string;
  scanCta: string;
}

// Generate a PNG QR for the referral URL. Dark modules on white so the badge's
// white card stays scannable; level M tolerates the badge's print/scale.
export async function buildReferralQrBuffer(url: string): Promise<Buffer> {
  return QRCode.toBuffer(url, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 640,
    color: { dark: '#12121cff', light: '#ffffffff' },
  });
}

export async function renderReferralBadge(input: ReferralBadgeInput): Promise<Buffer> {
  const fonts = await loadOverlayFonts();
  const qr = await buildReferralQrBuffer(input.referralUrl);
  const qrSrc = `data:image/png;base64,${qr.toString('base64')}`;

  // No monospace TTF is bundled (fonts.ts loads Inter only); the code is set
  // in Inter-bold with wide tracking to read as a code.
  const node: any = {
    type: 'div',
    props: {
      style: {
        width: BADGE.width,
        height: BADGE.height,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: BADGE.background,
        fontFamily: 'Inter',
        padding: '88px 72px',
      },
      children: [
        {
          type: 'div',
          props: {
            style: { display: 'flex', alignItems: 'center', gap: 16 },
            children: [
              { type: 'div', props: { style: { width: 18, height: 18, borderRadius: 9999, background: BADGE.accent } } },
              { type: 'div', props: { style: { fontSize: 40, fontWeight: 700, color: BADGE.text, letterSpacing: '0.28em' }, children: 'REALTOR' } },
            ],
          },
        },
        { type: 'div', props: { style: { marginTop: 18, fontSize: 30, color: BADGE.muted, textAlign: 'center' }, children: input.tagline } },
        {
          type: 'div',
          props: {
            style: { marginTop: 56, display: 'flex', flexDirection: 'column', alignItems: 'center', background: BADGE.card, borderRadius: 36, padding: 48 },
            children: [
              { type: 'img', props: { src: qrSrc, style: { width: 560, height: 560 } } },
              { type: 'div', props: { style: { marginTop: 24, fontSize: 44, fontWeight: 700, color: '#12121c', letterSpacing: '0.30em' }, children: input.code } },
            ],
          },
        },
        { type: 'div', props: { style: { marginTop: 40, fontSize: 28, color: BADGE.muted, textAlign: 'center' }, children: input.scanCta } },
        { type: 'div', props: { style: { marginTop: 18, fontSize: 36, fontWeight: 700, color: BADGE.accent, textAlign: 'center', maxWidth: 880 }, children: input.rewardLine } },
      ],
    },
  };

  const svg = await satori(node, {
    width: BADGE.width,
    height: BADGE.height,
    fonts: [
      { name: 'Inter', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  });

  // Flatten onto the opaque brand bg so the PNG carries no alpha channel.
  return sharp(Buffer.from(svg)).flatten({ background: BADGE.background }).png().toBuffer();
}
