import { getSettings } from '@reeltor/db';
import { isGenerativeTouchupConfigured } from '@reeltor/media/touchup';

/**
 * True when a generative photo edit can actually run on this instance: an image
 * model plus a usable LLM endpoint. An LLM key alone is not enough, and calling
 * the provider without an image model always fails.
 */
export async function generativeTouchupAvailable(): Promise<boolean> {
  try {
    const live = await getSettings([
      'LLM_API_KEY',
      'LLM_BASE_URL',
      'LLM_IMAGE_MODEL',
    ]);
    const overrides = Object.fromEntries(
      Object.entries(live).filter(([, value]) => Boolean(value)),
    );
    return isGenerativeTouchupConfigured({ ...process.env, ...overrides });
  } catch {
    return false;
  }
}
