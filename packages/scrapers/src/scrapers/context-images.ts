// context.dev image proxy for WAF-blocked photo CDNs.
//
// Some portals (e.g. Argenprop) sit behind an anti-bot CDN that serves an empty
// 200 to datacenter IPs — so the worker's direct photo download stores nothing
// usable even though the HTML scrape (which goes through a residential-IP
// unlocker) succeeded. context.dev's `/web/scrape/images` fetches the listing
// PAGE through its own proxy escalation (beating the WAF), MATERIALISES each
// image onto context.dev's CDN, and returns those CDN URLs. The worker can then
// download the CDN copies from its datacenter IP with no WAF in the path.
//
// One call per listing page (5 credits with enrichment). We host-pin the
// returned manifest to the source's photo-CDN family and drop logos/icons so a
// page's chrome never becomes a listing photo.

const CONTEXT_IMAGES_ENDPOINT =
  'https://api.context.dev/v1/web/scrape/images';

/** A materialised, downloadable listing photo from context.dev. */
export interface ContextHostedImage {
  /** Original source image URL (used for host-pinning + ordering). */
  src: string;
  /** context.dev CDN URL — fetch THIS, not `src` (it bypasses the origin WAF). */
  hostedUrl: string;
  /** MIME type context.dev reported for the hosted copy, when present. */
  mimetype?: string;
}

/** One entry of the `/web/scrape/images` response `images[]` array. */
export interface ContextManifestImage {
  src: string;
  element?: string;
  type?: 'url' | 'html' | 'base64';
  alt?: string | null;
  enrichment?: {
    width?: number;
    height?: number;
    mimetype?: string;
    /** Present only when `enrichment[hostedUrl]=true` succeeded for this image. */
    url?: string;
    /** Visual classification when `enrichment[classification]=true`. */
    type?: string;
  };
}

/** Classifications that are never listing photography (page chrome / branding). */
const NON_PHOTO_CLASSES = new Set([
  'logo',
  'wordmark',
  'icon',
  'pattern',
]);

/** True if `host` equals `domain` or is a subdomain of it (case-insensitive). */
function hostMatches(host: string, domain: string): boolean {
  const h = host.toLowerCase();
  const d = domain.toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

/** Build the GET URL with the hosted-copy + classification enrichments enabled. */
export function buildContextImagesUrl(pageUrl: string): string {
  const u = new URL(CONTEXT_IMAGES_ENDPOINT);
  u.searchParams.set('url', pageUrl);
  // Materialise images onto context.dev's CDN so we can download them without
  // hitting the origin WAF, and classify so we can drop logos/icons.
  u.searchParams.set('enrichment[hostedUrl]', 'true');
  u.searchParams.set('enrichment[classification]', 'true');
  return u.toString();
}

/**
 * Keep only the materialised listing photos from a manifest: external `url`
 * images whose ORIGINAL host belongs to the source's photo-CDN family and which
 * context.dev actually hosted. Inline SVG / data-URI entries and obvious chrome
 * (logo/wordmark/icon/pattern) are dropped. When `requireSrcIncludes` is given,
 * the source's photo-path token (e.g. `/static-content/` for Argenprop) is also
 * required — this keeps a same-host banner that context.dev misclassifies as
 * "photography" out of the gallery. Order and de-dup of the input are
 * preserved; the returned `hostedUrl` is what callers download.
 */
export function selectHostedListingImages(
  images: ContextManifestImage[],
  allowedDomains: readonly string[],
  requireSrcIncludes: readonly string[] = [],
): ContextHostedImage[] {
  const out: ContextHostedImage[] = [];
  const seen = new Set<string>();
  for (const img of images) {
    if (img.type && img.type !== 'url') continue;
    const hostedUrl = img.enrichment?.url;
    if (!hostedUrl) continue;
    let host: string;
    try {
      host = new URL(img.src).hostname;
    } catch {
      continue;
    }
    if (!allowedDomains.some((d) => hostMatches(host, d))) continue;
    if (
      requireSrcIncludes.length > 0 &&
      !requireSrcIncludes.some((tok) => img.src.includes(tok))
    ) {
      continue;
    }
    const cls = img.enrichment?.type;
    if (cls && NON_PHOTO_CLASSES.has(cls)) continue;
    if (seen.has(hostedUrl)) continue;
    seen.add(hostedUrl);
    out.push({ src: img.src, hostedUrl, mimetype: img.enrichment?.mimetype });
  }
  return out;
}

export interface FetchHostedImagesOpts {
  apiKey: string;
  /** Source photo-CDN domains to host-pin the manifest to. */
  allowedDomains: readonly string[];
  /** Optional source photo-path tokens (e.g. `/static-content/`) to require. */
  requireSrcIncludes?: readonly string[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Fetch a listing page's photos through context.dev and return their
 * downloadable CDN URLs. Throws on transport/HTTP/shape errors so the caller
 * can log + fall back; returns [] when context.dev found no host-pinned photos.
 */
export async function fetchHostedListingImages(
  pageUrl: string,
  opts: FetchHostedImagesOpts,
): Promise<ContextHostedImage[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 60_000);
  let res: Response;
  try {
    res = await fetchImpl(buildContextImagesUrl(pageUrl), {
      headers: { Authorization: `Bearer ${opts.apiKey}` },
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`context-images: request timed out for ${pageUrl}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    throw new Error(`context-images: HTTP ${res.status} for ${pageUrl}`);
  }
  const json = (await res.json()) as {
    success?: boolean;
    images?: ContextManifestImage[];
  };
  if (!json.success || !Array.isArray(json.images)) {
    throw new Error(`context-images: malformed response for ${pageUrl}`);
  }
  return selectHostedListingImages(
    json.images,
    opts.allowedDomains,
    opts.requireSrcIncludes ?? [],
  );
}
