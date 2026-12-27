/**
 * Shared chrome for every transactional email. Inline styles only (no <style>
 * block) so it survives Gmail/Outlook and so `htmlToText` never sees CSS.
 *
 * Light card on a warm off-white ground with the serif wordmark up top; the
 * dashboard is dark, but light email renders predictably across clients and
 * dark-mode inversion. Colours are the web `sand` palette
 * (apps/web/tailwind.config.ts): 300 for the button, 900 for text on it.
 */

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Primary CTA pill — sand-300 on sand-900 text (~9:1 contrast). */
export const EMAIL_BUTTON_STYLE =
  'display:inline-block;background:#D6B062;color:#171003;padding:12px 22px;border-radius:999px;text-decoration:none;font-weight:600;font-size:15px;';

/** Heading inside the card; email clients default <h1> to 2em, far too large. */
export const EMAIL_H1_STYLE =
  'margin:0 0 12px;font-size:22px;line-height:1.25;letter-spacing:-0.01em;color:#171003;';

/** Body paragraph. */
export const EMAIL_P_STYLE = 'margin:0 0 16px;color:#444444;font-size:15px;line-height:1.55;';

export function emailShell(inner: string, brand = 'Realtor'): string {
  const wordmark = brand
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<div style="background:#F4F0E8;padding:32px 12px;font-family:${FONT_STACK};color:#1c1917;">
  <div style="max-width:560px;margin:0 auto;">
    <div style="padding:0 6px 14px;font-family:Georgia,'Times New Roman',serif;font-size:20px;font-weight:700;color:#171003;">${wordmark}</div>
    <div style="background:#ffffff;border:1px solid #e9e2d3;border-radius:16px;padding:28px 28px 22px;">
${inner}
    </div>
  </div>
</div>`;
}
