// Realtor dev seed — populates the local DB with three locale-spanning
// agent personas, listings (incl. edge cases), conversations + messages,
// leads, and avatar + listing photos written under
// deterministic keys (locally by default; R2 only with explicit opt-in).
//
// Idempotent: nukes all rows belonging to the seed persona emails before
// re-inserting fresh, and overwrites seed assets in place.
//
// Run from saas/ root:
//   pnpm -F @reeltor/db exec tsx src/seed.ts
//
// Requires DATABASE_URL (loaded via dotenv from saas/.env). R2 writes also
// require REELTOR_SEED_REMOTE_R2=1 plus complete R2 credentials.

// IMPORTANT: ./seed-env must be the first import — it loads dotenv before any
// downstream module (./client) tries to read DATABASE_URL.
import { SAAS_ROOT_PATH as SAAS_ROOT } from './seed-env';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { and, eq } from 'drizzle-orm';
import { db } from './client';
import {
  agentProfile,
  conversations,
  leads,
  listingPhotos,
  listings,
  messages,
  users,
  viewings,
  whatsappSessions,
  marketHolidayPresets,
  type BrandPalette,
  type LeadPreferences,
} from './schema';
import { seedBrokerage } from './seed-brokerage';
import {
  chooseSeedStorage,
  resolveSeedPath,
  seedR2Credentials,
  writeSeedAsset,
  type SeedR2Credentials,
} from './seed-storage';

// ───────────────────────────────────────────────────────────────────────────
// R2 client
// ───────────────────────────────────────────────────────────────────────────

const SEED_ASSETS_DIR = resolve(SAAS_ROOT, 'seed-assets');
const LOCAL_R2_ROOT = resolve(SAAS_ROOT, '.local-r2');

function createDefaultR2Client(credentials: SeedR2Credentials): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${credentials.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    },
  });
}

type SeedR2Client = Pick<S3Client, 'send'>;

export function createSeedAssetUploader({
  environment = process.env,
  assetsDir = SEED_ASSETS_DIR,
  localRoot = LOCAL_R2_ROOT,
  r2Bucket,
  createR2Client = createDefaultR2Client,
  putObject = (client: SeedR2Client, input: ConstructorParameters<typeof PutObjectCommand>[0]) =>
    client.send(new PutObjectCommand(input)),
}: {
  environment?: NodeJS.ProcessEnv;
  assetsDir?: string;
  localRoot?: string;
  r2Bucket?: string;
  createR2Client?: (credentials: SeedR2Credentials) => SeedR2Client;
  putObject?: (client: SeedR2Client, input: ConstructorParameters<typeof PutObjectCommand>[0]) => Promise<unknown>;
} = {}): (localRel: string, key: string) => Promise<void> {
  const storage = chooseSeedStorage(environment);
  const credentials = seedR2Credentials(environment);
  const bucket = r2Bucket?.trim() || environment.R2_BUCKET?.trim() || 'reeltor';
  let r2Client: SeedR2Client | null = null;
  return async (localRel, key) => {
    const body = await readFile(resolveSeedPath(assetsDir, localRel, 'source'));
    await writeSeedAsset({
      mode: storage,
      localRoot,
      key,
      body,
      remoteWrite: async () => {
        if (!credentials) throw new Error('Remote seed storage requires complete R2 credentials');
        r2Client ??= createR2Client(credentials);
        await putObject(r2Client, {
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: 'image/png',
        });
      },
    });
    process.stdout.write(
      storage === 'remote'
        ? `  ↑ R2 ${key} (${(body.length / 1024).toFixed(0)} KB)\n`
        : `  ↓ local ${key} (${(body.length / 1024).toFixed(0)} KB)\n`,
    );
  };
}

const uploadFile = createSeedAssetUploader();

// ───────────────────────────────────────────────────────────────────────────
// Seed data
// ───────────────────────────────────────────────────────────────────────────

interface ListingSeed {
  slug: string;
  status: 'draft' | 'active' | 'pending' | 'sold' | 'rented' | 'held';
  addressFull: string;
  addressPublicPart: string;
  priceCents: number | null;
  currency: string;
  market?: 'AR' | 'BR' | 'UAE' | 'US' | null;
  fees?: Array<{ key: string; amountCents: number; currency: string; cadence: 'monthly' | 'annual' }>;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  amenities: string[];
  descriptionLong: string;
  notes: string | null;
  fieldVisibility?: Record<string, 'public' | 'private'>;
  photos: string[]; // local seed-assets paths under listings/
  // UX-REVIEW-2026-05-23 H5 — when true, the row is flagged is_sample so the
  // /app/listings UI renders the "Sample" badge and sinks it to the bottom
  // of every sort order. Excluded from the public /u/<slug> profile and
  // contact-lead celebration via the guards in _contact-action.ts.
  isSample?: boolean;
}

interface ConversationSeed {
  listingSlug: string | null;
  buyerJid: string;
  buyerName: string;
  buyerLocale: string;
  mode: 'auto' | 'escalated' | 'awaiting_agent' | 'taken_over' | 'paused' | 'opted_out';
  lastMessageOffsetMinutes: number; // minutes ago from "now"
  messages: Array<{
    direction: 'in' | 'out' | 'escalation_out' | 'agent_reply_in' | 'system';
    body: string;
    offsetMinutes: number;
    aiMeta?: Record<string, unknown>;
  }>;
  lead?: {
    state: 'soft' | 'qualified';
    preferences: LeadPreferences;
  };
}

interface AgentSeed {
  email: string;
  brandName: string;
  profile: {
    slug: string;
    previousSlugs: string[];
    displayName: string;
    bio: string;
    specialty: string;
    city: string;
    avatarFile: string;
    personalWhatsappE164: string;
    palette: BrandPalette;
    languages: string[];
  };
  whatsapp: { paired: boolean; workJid?: string };
  listings: ListingSeed[];
  conversations: ConversationSeed[];
}

const PALETTE_INK: BrandPalette = {
  primary: '#0f172a', accent: '#dc2626', surface: '#fafaf9', ink: '#18181b',
};
const PALETTE_TERRACOTTA: BrandPalette = {
  primary: '#7c2d12', accent: '#0e7490', surface: '#fef7ed', ink: '#27272a',
};
const PALETTE_TROPICAL: BrandPalette = {
  primary: '#064e3b', accent: '#f59e0b', surface: '#fef9c3', ink: '#1c1917',
};

const AGENTS: AgentSeed[] = [
  // ─── EN — Emily Chen, NYC luxury condo specialist ─────────────────────
  // NOTE: DEV_BYPASS_AUTH=1 resolves this persona by email so it lands
  // logged-in on her workspace — the audit then sees real seeded data in
  // /app/*. The other two agents are used for public-profile and isolation
  // testing, resolved by their own emails per locale.
  {
    email: 'emily.chen@reeltor.local',
    brandName: 'Chen Residential',
    profile: {
      slug: 'emily-chen-nyc',
      previousSlugs: ['e-chen', 'emily-chen'],
      displayName: 'Emily Chen',
      bio: 'Manhattan + Brooklyn condo specialist. I respond same-day, take photos worth showing your in-laws, and never list anything I would not buy myself.',
      specialty: 'Luxury condos · Manhattan, Brooklyn',
      city: 'New York, NY',
      avatarFile: 'avatars/agent-en-emily.png',
      personalWhatsappE164: '+12125550178',
      palette: PALETTE_INK,
      // UX-REVIEW-2026-05-23 L4 — seed each persona with exactly the locale
      // they primarily serve so the LANGUAGES section of the Settings form
      // is not empty on first sign-in. Codes match @reeltor/i18n locales.
      languages: ['en'],
    },
    whatsapp: { paired: false }, // unpaired — surfaces the empty-state UX
    listings: [
      {
        slug: 'tribeca-greenwich-penthouse',
        status: 'active',
        addressFull: '120 Greenwich St #PH4, New York, NY 10006',
        addressPublicPart: 'Greenwich St, Tribeca',
        priceCents: 489500000, currency: 'USD',
        beds: 3, baths: 2, m2: 245,
        amenities: ['Concierge', 'Roof deck', 'Wine cellar', 'EV charging', 'Pet spa'],
        descriptionLong: 'Triple-exposure penthouse with a wraparound terrace overlooking the Hudson and the Freedom Tower. Pinned natural light morning through sunset; chef kitchen with paneled Sub-Zero and waterfall Calacatta; primary suite with steam shower and dressing room. Building amenities include a 24-hour attended lobby, fitness center with Peloton studio, and a private wine cellar.',
        notes: 'Owner motivated — willing to entertain offers above $4.7M. Tax abatement runs through 2028.',
        fieldVisibility: { addressFull: 'private', notes: 'private' },
        photos: [
          'listings/01-manhattan-living-dusk.png',
          'listings/02-chef-kitchen-marble.png',
          'listings/04-master-bedroom-beams.png',
          'listings/05-spa-bathroom-stone.png',
          'listings/10-dining-walnut.png',
          'listings/11-home-office-green.png',
          'listings/17-tribeca-loft-kitchen.png',
          'listings/13-compact-condo-living.png',
          'listings/07-recoleta-balcony.png',
          'listings/06-cedar-house-dusk.png',
        ],
      },
      {
        slug: 'soho-mercer-loft',
        status: 'active',
        addressFull: '88 Mercer St #5, New York, NY 10012',
        addressPublicPart: 'Mercer St, SoHo',
        priceCents: 295000000, currency: 'USD',
        beds: 2, baths: 2, m2: 168,
        amenities: ['Cast iron details', 'Original hardwood', 'Keyed elevator'],
        descriptionLong: 'Keyed-elevator loft in a cast-iron landmark. 11-foot ceilings, original wide-plank floors, and three exposures across the corner. Renovated kitchen with butcher block island; flexible second bedroom suited for an office or media room.',
        notes: null,
        photos: [
          'listings/17-tribeca-loft-kitchen.png',
          'listings/03-palermo-loft-brick.png',
          'listings/11-home-office-green.png',
          'listings/10-dining-walnut.png',
          'listings/01-manhattan-living-dusk.png',
          'listings/04-master-bedroom-beams.png',
        ],
      },
      {
        slug: 'westchester-modern-house',
        status: 'sold',
        addressFull: '17 Hawthorne Ln, Bedford, NY 10506',
        addressPublicPart: 'Hawthorne Ln, Bedford',
        priceCents: 318000000, currency: 'USD',
        beds: 4, baths: 3, m2: 332,
        amenities: ['Pool', 'Solar', 'Smart home', 'Heated floors'],
        descriptionLong: 'Architect-designed modern with infinity pool and 1.4 acres of mature plantings. Closed at full ask in 9 days, March 2026.',
        notes: 'Reference comp for the Sound Beach pitch deck.',
        photos: [
          'listings/06-cedar-house-dusk.png',
          'listings/09-infinity-pool.png',
          'listings/05-spa-bathroom-stone.png',
          'listings/10-dining-walnut.png',
        ],
      },
      {
        slug: 'brooklyn-dumbo-water-st',
        status: 'active',
        addressFull: '60 Water St #PH-A, Brooklyn, NY 11201',
        addressPublicPart: 'Water St, DUMBO',
        priceCents: 215000000, currency: 'USD',
        beds: 2, baths: 2, m2: 132,
        amenities: ['River view', 'Doorman', 'Cold storage'],
        descriptionLong: '🌉 Bridge-view two-bed at the foot of the Manhattan Bridge. Floor-to-ceiling glass facing east; doorman building with a private cold storage room for grocery deliveries.',
        notes: null,
        photos: [
          'listings/13-compact-condo-living.png',
          'listings/04-master-bedroom-beams.png',
        ],
      },
      {
        slug: 'gramercy-pied-a-terre',
        status: 'draft',
        addressFull: '40 E 19th St #6B, New York, NY 10003',
        addressPublicPart: 'East 19th St, Gramercy',
        priceCents: 178000000, currency: 'USD',
        beds: 1, baths: 1, m2: 86,
        amenities: ['Park key', 'Pre-war'],
        descriptionLong: 'Quiet pre-war one bed two blocks off Gramercy Park with private park key. Photo set being reshot — listing not yet active.',
        notes: 'Waiting on stager confirmation before going live.',
        photos: ['listings/13-compact-condo-living.png'],
      },
      {
        slug: 'longwood-fixer',
        status: 'pending',
        addressFull: '744 Longwood Ave #2F, Bronx, NY 10455',
        addressPublicPart: 'Longwood Ave, Bronx',
        priceCents: 38900000, currency: 'USD',
        beds: 3, baths: 1, m2: 92,
        amenities: ['Needs renovation', 'High ceilings'],
        descriptionLong: 'Estate sale, sold as-is. Original 1920s details under decades of paint; good bones, needs full kitchen and bath. Photos pending professional reshoot.',
        notes: null,
        photos: [],
      },
      // UX-REVIEW-2026-05-23 H5 — Track 06 sample listing. Surfaces the
      // "Sample" badge in /app/listings and gives a brand-new account
      // something to share / test the contact form against. Excluded
      // from the public /u/<slug> profile and from first-lead celebration.
      {
        slug: 'sample-upper-west-side-condo',
        status: 'active',
        addressFull: '320 W 86th St #12C, New York, NY 10024',
        addressPublicPart: 'West 86th St, Upper West Side',
        priceCents: 198500000, currency: 'USD',
        beds: 2, baths: 2, m2: 110,
        amenities: ['Doorman', 'Park view', 'Roof deck', 'Sample listing'],
        descriptionLong: 'This is a sample listing — a polished example of what your real listings will look like to buyers. Share the link, test the contact form end-to-end, and see exactly how a lead lands in your inbox. Replace it any time with one of your own.',
        notes: null,
        photos: [
          'listings/01-manhattan-living-dusk.png',
          'listings/02-chef-kitchen-marble.png',
          'listings/04-master-bedroom-beams.png',
        ],
        isSample: true,
      },
    ],
    conversations: [
      {
        listingSlug: 'tribeca-greenwich-penthouse',
        buyerJid: 'web:seed_buyer_priya',
        buyerName: 'Priya Bhatt',
        buyerLocale: 'en',
        mode: 'awaiting_agent',
        lastMessageOffsetMinutes: 38,
        messages: [
          { direction: 'in', body: 'Hi Emily — is the PH4 unit still available? Looking for end-of-month closing if possible.', offsetMinutes: 240 },
          { direction: 'out', body: 'Yes still active. I can do a virtual walk-through tomorrow morning or in-person Thursday after 4pm — what works?', offsetMinutes: 230, aiMeta: { source: 'ai_assist' } },
          { direction: 'in', body: 'Thursday 4:30 works. Do you handle the offer paperwork or should I bring my attorney?', offsetMinutes: 38 },
        ],
        lead: { state: 'qualified', preferences: { budgetMinUsd: 4200000, budgetMaxUsd: 5500000, beds: 3, timeline: '30 days', financing: 'cash + bridge' } },
      },
      {
        listingSlug: 'soho-mercer-loft',
        buyerJid: 'web:seed_buyer_jonas',
        buyerName: 'Jonas Lindqvist',
        buyerLocale: 'en',
        mode: 'auto',
        lastMessageOffsetMinutes: 180,
        messages: [
          { direction: 'in', body: 'Hi! Is the Mercer loft pet friendly? We have a Bernese.', offsetMinutes: 240 },
          { direction: 'out', body: 'Yes — building allows up to two dogs, no weight limit, with board approval. Happy to share the application.', offsetMinutes: 180, aiMeta: { source: 'ai_assist' } },
        ],
        lead: { state: 'soft', preferences: { beds: 2, neighborhoods: ['SoHo', 'NoHo'], notes: 'pet-friendly is non-negotiable' } },
      },
      {
        listingSlug: 'brooklyn-dumbo-water-st',
        buyerJid: 'web:seed_buyer_unread',
        buyerName: 'Marisol Rivera',
        buyerLocale: 'en',
        mode: 'auto',
        lastMessageOffsetMinutes: 6,
        messages: [
          { direction: 'in', body: 'Saw your post — open to coming this weekend?', offsetMinutes: 6 },
        ],
        lead: { state: 'soft', preferences: { timeline: 'flexible' } },
      },
      {
        listingSlug: null,
        buyerJid: '12125559921@s.whatsapp.net',
        buyerName: 'David',
        buyerLocale: 'en',
        mode: 'opted_out',
        lastMessageOffsetMinutes: 4320,
        messages: [
          { direction: 'in', body: 'STOP', offsetMinutes: 4320 },
          { direction: 'system', body: 'Buyer opted out via STOP keyword', offsetMinutes: 4320 },
        ],
      },
    ],
  },

  // ─── es-AR — Mateo Iglesias, Buenos Aires Palermo/Recoleta ─────────────
  {
    email: 'mateo.iglesias@reeltor.local',
    brandName: 'Iglesias Inmuebles',
    profile: {
      slug: 'mateo-iglesias-ba',
      previousSlugs: ['m-iglesias'],
      displayName: 'Mateo Iglesias',
      bio: 'Especialista en propiedades premium en Palermo, Recoleta y Belgrano. Vos me escribís, yo te contesto el mismo día — sin vueltas. 12 años en el mercado porteño.',
      specialty: 'Departamentos premium · Palermo, Recoleta',
      city: 'Buenos Aires',
      avatarFile: 'avatars/agent-esar-mateo.png',
      personalWhatsappE164: '+5491145558821',
      palette: PALETTE_TERRACOTTA,
      // UX-REVIEW-2026-05-23 L4 — locale-matched single language.
      languages: ['es-AR'],
    },
    whatsapp: { paired: true, workJid: '5491145558821@s.whatsapp.net' },
    listings: [
      {
        slug: 'palermo-soho-arce-loft',
        status: 'active',
        addressFull: 'Arce 950, Palermo, CABA, Argentina',
        addressPublicPart: 'Arce, Palermo Soho',
        priceCents: 38500000, currency: 'USD',
        market: 'AR' as const,
        fees: [{ key: 'expensas', amountCents: 65000_00, currency: 'ARS', cadence: 'monthly' as const }],
        beds: 2, baths: 2, m2: 140,
        amenities: ['Balcón francés', 'Cochera fija', 'Amenities', 'Parrilla'],
        descriptionLong: 'Loft reciclado a metros del Bosque de Palermo, con doble altura, parquet original restaurado y enormes ventanales orientados al oeste. Cocina abierta con isla, dos baños completos y cochera fija en planta baja.',
        notes: 'El vendedor acepta dólar billete o transferencia internacional vía escribano.',
        photos: [
          'listings/03-palermo-loft-brick.png',
          'listings/12-palermo-facade.png',
          'listings/02-chef-kitchen-marble.png',
          'listings/04-master-bedroom-beams.png',
          'listings/10-dining-walnut.png',
          'listings/05-spa-bathroom-stone.png',
          'listings/07-recoleta-balcony.png',
          'listings/11-home-office-green.png',
        ],
      },
      {
        slug: 'recoleta-callao-clasico',
        status: 'active',
        addressFull: 'Av. Callao 1502, Recoleta, CABA, Argentina',
        addressPublicPart: 'Av. Callao, Recoleta',
        priceCents: null, currency: 'ARS',
        market: 'AR' as const,
        fees: [{ key: 'expensas', amountCents: 85000_00, currency: 'ARS', cadence: 'monthly' as const }],
        beds: 3, baths: 2, m2: 175,
        amenities: ['Pisos de pinotea', 'Balcón francés', 'Service'],
        descriptionLong: 'Clásico tres ambientes en pleno corazón de Recoleta, frente a plaza arbolada. Pisos de pinotea originales, molduras de yeso, dos baños con bañera de hierro fundido. Edificio de categoría con encargado permanente.',
        notes: null,
        photos: [
          'listings/07-recoleta-balcony.png',
          'listings/10-dining-walnut.png',
          'listings/04-master-bedroom-beams.png',
          'listings/11-home-office-green.png',
          'listings/05-spa-bathroom-stone.png',
        ],
      },
      {
        slug: 'belgrano-r-casa-jardin',
        status: 'active',
        addressFull: 'Echeverría 2899, Belgrano R, CABA, Argentina',
        addressPublicPart: 'Echeverría, Belgrano R',
        priceCents: 78000000, currency: 'USD',
        beds: 4, baths: 3, m2: 280,
        amenities: ['Jardín', 'Pileta', 'Quincho', 'Cochera doble'],
        descriptionLong: 'Casa de tres plantas con pileta climatizada y jardín en lote de 12 x 36. Living comedor con doble altura, cuatro dormitorios en suite y quincho techado con parrilla a leña.',
        notes: 'Tasada en USD 850K — propietario evalúa permutas en condominio Palermo Chico.',
        photos: [
          'listings/06-cedar-house-dusk.png',
          'listings/09-infinity-pool.png',
          'listings/10-dining-walnut.png',
        ],
      },
      {
        slug: 'palermo-hollywood-thames',
        status: 'sold',
        addressFull: 'Thames 1880, Palermo Hollywood, CABA, Argentina',
        addressPublicPart: 'Thames, Palermo Hollywood',
        priceCents: 22500000, currency: 'USD',
        beds: 1, baths: 1, m2: 62,
        amenities: ['Amenities', 'Coworking'],
        descriptionLong: 'Monoambiente premium con coworking y rooftop. Vendido en 11 días, abril 2026.',
        notes: null,
        photos: ['listings/13-compact-condo-living.png'],
      },
      {
        slug: 'puerto-madero-pozo',
        status: 'draft',
        addressFull: 'Olga Cossettini 1500, Puerto Madero, CABA, Argentina',
        addressPublicPart: 'Olga Cossettini, Puerto Madero',
        priceCents: null, currency: 'ARS',
        beds: 2, baths: 2, m2: 95,
        amenities: ['Amenities', 'Vista al río'],
        descriptionLong: 'Unidad en pozo, entrega Q3 2027 — borrador, esperando renders finales del desarrollador.',
        notes: 'No publicar hasta tener carpeta legal completa.',
        photos: [],
      },
      // UX-REVIEW-2026-05-23 H5 — Track 06 sample listing (es-AR, voseo).
      {
        slug: 'sample-palermo-chico-tres-ambientes',
        status: 'active',
        addressFull: 'Av. del Libertador 4500, Palermo Chico, CABA, Argentina',
        addressPublicPart: 'Av. del Libertador, Palermo Chico',
        priceCents: 32000000, currency: 'USD',
        beds: 2, baths: 2, m2: 105,
        amenities: ['Balcón francés', 'Cochera fija', 'Sample / ejemplo'],
        descriptionLong: 'Esto es una propiedad de ejemplo — así van a verse tus publicaciones reales. Compartí el link con un amigo, probá el formulario de contacto y vas a ver cómo entra el primer lead a tu bandeja. Cuando quieras, la reemplazás por una tuya.',
        notes: null,
        photos: [
          'listings/03-palermo-loft-brick.png',
          'listings/07-recoleta-balcony.png',
          'listings/10-dining-walnut.png',
        ],
        isSample: true,
      },
    ],
    conversations: [
      {
        listingSlug: 'palermo-soho-arce-loft',
        buyerJid: '5491133337777@s.whatsapp.net',
        buyerName: 'Florencia Pérez',
        buyerLocale: 'es',
        mode: 'taken_over',
        lastMessageOffsetMinutes: 95,
        messages: [
          { direction: 'in', body: 'Mateo! Vi el loft de Arce, te molestaría si voy mañana 11hs?', offsetMinutes: 600 },
          { direction: 'agent_reply_in', body: 'Dale Flor, te espero. Tocá timbre 4B.', offsetMinutes: 590 },
          { direction: 'in', body: 'Listo, fuimos con mi marido. Una pregunta: aceptan oferta a USD 360k?', offsetMinutes: 200 },
          { direction: 'agent_reply_in', body: 'Lo charlo con el propietario hoy y te aviso a la tarde.', offsetMinutes: 95 },
        ],
        lead: { state: 'qualified', preferences: { budgetMaxUsd: 380000, beds: 2, financing: 'efectivo', timeline: '45 días', languages: ['es'] } },
      },
      {
        listingSlug: 'recoleta-callao-clasico',
        buyerJid: '5491166669090@s.whatsapp.net',
        buyerName: 'Joaquín Romero',
        buyerLocale: 'es',
        mode: 'auto',
        lastMessageOffsetMinutes: 30,
        messages: [
          { direction: 'in', body: 'Hola, sigue disponible el de Callao?', offsetMinutes: 90 },
          { direction: 'out', body: 'Hola Joaquín, sí. Querés que te pase ficha técnica con expensas y reglamento?', offsetMinutes: 86, aiMeta: { source: 'ai_assist' } },
          { direction: 'in', body: 'Sí dale, mandame todo lo que tengas.', offsetMinutes: 30 },
        ],
        lead: { state: 'soft', preferences: { neighborhoods: ['Recoleta'], beds: 3 } },
      },
      {
        listingSlug: 'belgrano-r-casa-jardin',
        buyerJid: 'web:seed_buyer_consorcio',
        buyerName: 'Estudio Consorcio',
        buyerLocale: 'es',
        // WS-1 / IS-2: 'awaiting_agent' is the canonical persisted value for an
        // AI-handed-off thread (what the inbox "needs you" filter + dashboard
        // query). The runner now writes this; seed must match so the demo's
        // escalated thread actually appears in that tab.
        mode: 'awaiting_agent',
        lastMessageOffsetMinutes: 1440,
        messages: [
          { direction: 'in', body: 'Buenos días, estamos representando a un inversor extranjero interesado en propiedades en Belgrano. Podemos coordinar visita?', offsetMinutes: 1500 },
          { direction: 'escalation_out', body: 'Pasando con Mateo para coordinar — caso institucional.', offsetMinutes: 1490 },
          { direction: 'system', body: 'Modo escalado: agente humano requerido.', offsetMinutes: 1490 },
        ],
        lead: { state: 'qualified', preferences: { budgetMaxUsd: 1200000, notes: 'Buyer institucional, prefiere ARS' } },
      },
    ],
  },

  // ─── pt-BR — Luana Ferreira, São Paulo Jardins ─────────────────────────
  {
    email: 'luana.ferreira@reeltor.local',
    brandName: 'Ferreira Imóveis de Autor',
    profile: {
      slug: 'luana-ferreira-sp',
      previousSlugs: ['l-ferreira', 'luana-ferreira'],
      displayName: 'Luana Ferreira',
      bio: 'Imóveis de assinatura nos Jardins, Vila Madalena e Pinheiros. Sua mensagem aqui não fica no ar — eu respondo no mesmo dia, sem enrolação. Onze anos no mercado paulistano.',
      specialty: 'Imóveis premium · Jardins, Vila Madalena',
      city: 'São Paulo',
      avatarFile: 'avatars/agent-ptbr-luana.png',
      personalWhatsappE164: '+5511996635544',
      palette: PALETTE_TROPICAL,
      // UX-REVIEW-2026-05-23 L4 — locale-matched single language.
      languages: ['pt-BR'],
    },
    whatsapp: { paired: true, workJid: '5511996635544@s.whatsapp.net' },
    listings: [
      {
        slug: 'jardins-haddock-lobo-cobertura',
        status: 'active',
        addressFull: 'R. Haddock Lobo 1500, Jardim Paulista, São Paulo - SP, 01414-002',
        addressPublicPart: 'Haddock Lobo, Jardins',
        priceCents: 1850000000, currency: 'USD',
        market: 'BR' as const,
        fees: [
          { key: 'condominio', amountCents: 280000_00, currency: 'BRL', cadence: 'monthly' as const },
          { key: 'iptu', amountCents: 960000_00, currency: 'BRL', cadence: 'annual' as const },
        ],
        beds: 4, baths: 5, m2: 380,
        amenities: ['Cobertura', 'Piscina privativa', 'Adega', 'Sala de cinema', 'Vista para o Parque'],
        descriptionLong: 'Cobertura duplex assinada por escritório premiado, com piscina privativa, adega climatizada para 240 garrafas e vista total para o Parque Trianon. Sala de estar pé-direito duplo, quatro suítes amplas e quarto de hóspedes integrado ao terraço.',
        notes: 'Proprietário negocia condições com pagamento em dólar.',
        photos: [
          'listings/08-jardins-penthouse-living.png',
          'listings/02-chef-kitchen-marble.png',
          'listings/04-master-bedroom-beams.png',
          'listings/05-spa-bathroom-stone.png',
          'listings/09-infinity-pool.png',
          'listings/10-dining-walnut.png',
          'listings/14-sp-terrace-dusk.png',
          'listings/01-manhattan-living-dusk.png',
          'listings/11-home-office-green.png',
        ],
      },
      {
        slug: 'vila-madalena-aspicuelta-flat',
        status: 'active',
        addressFull: 'R. Aspicuelta 480, Vila Madalena, São Paulo - SP',
        addressPublicPart: 'Aspicuelta, Vila Madalena',
        priceCents: 89000000, currency: 'BRL',
        market: 'BR' as const,
        fees: [{ key: 'condominio', amountCents: 95000_00, currency: 'BRL', cadence: 'monthly' as const }],
        beds: 2, baths: 2, m2: 95,
        amenities: ['Sacada gourmet', 'Coworking', 'Bicicletário'],
        descriptionLong: 'Flat reformado a três quadras do metrô, com sacada gourmet voltada para o nascente, cozinha integrada e suíte master com walking closet. Prédio com coworking, salão de festas e bicicletário.',
        notes: null,
        photos: [
          'listings/13-compact-condo-living.png',
          'listings/02-chef-kitchen-marble.png',
          'listings/04-master-bedroom-beams.png',
          'listings/05-spa-bathroom-stone.png',
          'listings/14-sp-terrace-dusk.png',
          'listings/11-home-office-green.png',
          'listings/10-dining-walnut.png',
        ],
      },
      {
        slug: 'ilhabela-bangalo-praia',
        status: 'active',
        addressFull: 'Av. Princesa Isabel 700, Praia do Curral, Ilhabela - SP',
        addressPublicPart: 'Praia do Curral, Ilhabela',
        priceCents: 32500000, currency: 'BRL',
        beds: 3, baths: 2, m2: 165,
        amenities: ['Praia', 'Jardim', 'Quintal', 'Churrasqueira'],
        descriptionLong: 'Bangalô à beira-mar com jardim tropical, churrasqueira coberta e acesso direto à areia. Três suítes, hammock entre coqueiros e cozinha aberta para o quintal. Distância 7h de São Paulo de carro.',
        notes: null,
        photos: [
          'listings/15-beach-bungalow.png',
          'listings/09-infinity-pool.png',
          'listings/10-dining-walnut.png',
          'listings/04-master-bedroom-beams.png',
        ],
      },
      {
        slug: 'pinheiros-cardeal-quinhentos',
        status: 'held',
        addressFull: 'R. Cardeal Arcoverde 500, Pinheiros, São Paulo - SP',
        addressPublicPart: 'Cardeal Arcoverde, Pinheiros',
        priceCents: 145000000, currency: 'BRL',
        beds: 3, baths: 3, m2: 210,
        amenities: ['Cobertura', 'Sacada gourmet'],
        descriptionLong: 'Cobertura em prédio anos 70 reformado, com terraço para 30 pessoas e churrasqueira a carvão. Em pausa até voltarmos com nova proposta de preço.',
        notes: 'Proprietário pediu para pausar — voltaremos em 60 dias.',
        photos: [
          'listings/14-sp-terrace-dusk.png',
          'listings/10-dining-walnut.png',
          'listings/04-master-bedroom-beams.png',
        ],
      },
      {
        slug: 'tatuape-rua-azevedo-pequeno',
        status: 'active',
        addressFull: 'R. Azevedo Soares 1820, Tatuapé, São Paulo - SP',
        addressPublicPart: 'Azevedo Soares, Tatuapé',
        priceCents: 42000000, currency: 'BRL',
        beds: 2, baths: 1, m2: 68,
        amenities: ['Próximo ao metrô', 'Reformado'],
        descriptionLong: 'Apartamento compacto totalmente reformado, próximo ao metrô Tatuapé. Cozinha americana, suíte com armários planejados, sala integrada.',
        notes: null,
        photos: ['listings/13-compact-condo-living.png'],
      },
      {
        slug: 'mooca-fixer-bento-frias',
        status: 'draft',
        addressFull: 'R. Bento Frias 1200, Mooca, São Paulo - SP',
        addressPublicPart: 'Bento Frias, Mooca',
        priceCents: 35000000, currency: 'BRL',
        beds: 3, baths: 1, m2: 110,
        amenities: ['Para reformar', 'Pé direito alto'],
        descriptionLong: 'Apartamento dos anos 50 para reforma completa. Piso de tacos originais sob carpete, pé direito 3,10m, três janelas grandes para a rua arborizada. Borrador — aguardando vistoria.',
        notes: 'Quartos sem armários, encanamento de ferro.',
        photos: ['listings/16-fixer-upper-empty.png'],
      },
      {
        slug: 'sold-itaim-bibi-jeronimo',
        status: 'sold',
        addressFull: 'R. Jerônimo da Veiga 350, Itaim Bibi, São Paulo - SP',
        addressPublicPart: 'Jerônimo da Veiga, Itaim Bibi',
        priceCents: 198000000, currency: 'USD',
        beds: 4, baths: 4, m2: 295,
        amenities: ['Vista', 'Cobertura'],
        descriptionLong: 'Cobertura vendida em fevereiro 2026 — referência de comp para imóveis no eixo Itaim/Jardins.',
        notes: null,
        photos: [],
      },
      // UX-REVIEW-2026-05-23 H5 — Track 06 sample listing (pt-BR).
      {
        slug: 'sample-pinheiros-flat-exemplo',
        status: 'active',
        addressFull: 'R. dos Pinheiros 1800, Pinheiros, São Paulo - SP, 05422-001',
        addressPublicPart: 'R. dos Pinheiros, Pinheiros',
        priceCents: 125000000, currency: 'BRL',
        beds: 2, baths: 2, m2: 88,
        amenities: ['Sacada gourmet', 'Coworking', 'Exemplo / sample'],
        descriptionLong: 'Este é um anúncio de exemplo — assim que seus imóveis vão aparecer para os compradores. Compartilhe o link, teste o formulário de contato e veja o primeiro lead chegando na sua caixa de entrada. Quando quiser, é só substituir por um imóvel seu.',
        notes: null,
        photos: [
          'listings/13-compact-condo-living.png',
          'listings/14-sp-terrace-dusk.png',
          'listings/02-chef-kitchen-marble.png',
        ],
        isSample: true,
      },
    ],
    conversations: [
      {
        listingSlug: 'jardins-haddock-lobo-cobertura',
        buyerJid: '5511988887777@s.whatsapp.net',
        buyerName: 'Ricardo Almeida',
        buyerLocale: 'pt',
        mode: 'awaiting_agent',
        lastMessageOffsetMinutes: 12,
        messages: [
          { direction: 'in', body: 'Luana, boa tarde. A cobertura ainda está disponível? Estamos prontos para visitar.', offsetMinutes: 200 },
          { direction: 'out', body: 'Oi Ricardo! Disponível sim — posso amanhã às 15h ou sábado de manhã. Qual fica melhor?', offsetMinutes: 195, aiMeta: { source: 'ai_assist' } },
          { direction: 'in', body: 'Sábado 10h fechado. Pode confirmar com a portaria por favor?', offsetMinutes: 12 },
        ],
        lead: { state: 'qualified', preferences: { budgetMinUsd: 1500000, budgetMaxUsd: 2200000, beds: 4, neighborhoods: ['Jardins'], timeline: '60 dias' } },
      },
      {
        listingSlug: 'vila-madalena-aspicuelta-flat',
        buyerJid: 'web:seed_buyer_carla',
        buyerName: 'Carla Mendes',
        buyerLocale: 'pt',
        mode: 'auto',
        lastMessageOffsetMinutes: 70,
        messages: [
          { direction: 'in', body: 'Oi! O flat aceita pet? Tenho um schnauzer.', offsetMinutes: 120 },
          { direction: 'out', body: 'Oi Carla! Aceita sim, sem restrição de porte. Quer agendar uma visita?', offsetMinutes: 100, aiMeta: { source: 'ai_assist' } },
          { direction: 'in', body: 'Quero! Tenho disponibilidade quarta após 18h.', offsetMinutes: 70 },
        ],
        lead: { state: 'soft', preferences: { neighborhoods: ['Vila Madalena', 'Pinheiros'], notes: 'pet-friendly obrigatório' } },
      },
      {
        listingSlug: 'ilhabela-bangalo-praia',
        buyerJid: '5511944443210@s.whatsapp.net',
        buyerName: 'Eduardo Tanaka',
        buyerLocale: 'pt',
        mode: 'paused',
        lastMessageOffsetMinutes: 7200,
        messages: [
          { direction: 'in', body: 'Olá, achei o bangalô bem interessante. Quanto o IPTU?', offsetMinutes: 7300 },
          { direction: 'out', body: 'Oi Eduardo — IPTU R$ 1.840/ano, condomínio R$ 750. Quer agendar visita no próximo final de semana?', offsetMinutes: 7290, aiMeta: { source: 'ai_assist' } },
          { direction: 'system', body: 'Conversa pausada pelo agente.', offsetMinutes: 7200 },
        ],
      },
      {
        listingSlug: null,
        buyerJid: 'web:seed_buyer_general',
        buyerName: 'Sofia Ortiz',
        buyerLocale: 'pt',
        mode: 'auto',
        lastMessageOffsetMinutes: 22,
        messages: [
          { direction: 'in', body: 'Oi Luana, vi seu perfil — vocês trabalham também com aluguel de temporada?', offsetMinutes: 22 },
        ],
        lead: { state: 'soft', preferences: { notes: 'consulta institucional' } },
      },
    ],
  },
];

// ───────────────────────────────────────────────────────────────────────────
// Seed runner
// ───────────────────────────────────────────────────────────────────────────

function dateMinutesAgo(min: number): Date {
  return new Date(Date.now() - min * 60_000);
}
function dateDaysAgo(d: number): Date {
  return new Date(Date.now() - d * 86_400_000);
}
function todayViewingSlotUtc(): { startAt: Date; endAt: Date } {
  const now = new Date();
  const midnightUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0);
  const dayEndUtc = midnightUtc + 24 * 60 * 60_000;
  let startMs = midnightUtc + 16 * 60 * 60_000;
  if (now.getTime() > startMs - 30 * 60_000) {
    const soonMs = now.getTime() + 45 * 60_000;
    startMs = soonMs + 30 * 60_000 < dayEndUtc ? soonMs : midnightUtc + 15 * 60 * 60_000;
  }
  startMs = Math.round(startMs / (15 * 60_000)) * (15 * 60_000);
  if (startMs + 30 * 60_000 >= dayEndUtc) startMs = dayEndUtc - 60 * 60_000;
  return { startAt: new Date(startMs), endAt: new Date(startMs + 30 * 60_000) };
}

async function nukeAgent(userId: string): Promise<void> {
  // Cascade order: messages → conversations, listing_photos → listings, viewings, leads,
  // whatsapp_sessions, agent_profile.
  // Most have ON DELETE CASCADE so deleting parents is sufficient.
  await db.delete(viewings).where(eq(viewings.userId, userId));
  await db.delete(conversations).where(eq(conversations.userId, userId));
  await db.delete(listings).where(eq(listings.userId, userId));
  await db.delete(leads).where(eq(leads.userId, userId));
  await db.delete(whatsappSessions).where(eq(whatsappSessions.userId, userId));
  await db.delete(agentProfile).where(eq(agentProfile.userId, userId));
}

async function seedAgent(seed: AgentSeed): Promise<void> {
  process.stdout.write(`\n▸ ${seed.email}  (${seed.profile.displayName})\n`);

  // 1. Upsert user — keeps the row stable across re-runs (keyed by email)
  const [user] = await db
    .insert(users)
    .values({ email: seed.email, brandName: seed.brandName })
    .onConflictDoUpdate({
      target: users.email,
      set: { email: seed.email, brandName: seed.brandName },
    })
    .returning();
  if (!user) throw new Error(`user upsert failed for ${seed.email}`);

  // 2. Nuke prior seeded children — safest path to a clean rerun
  await nukeAgent(user.id);

  // 3. Avatar upload
  const avatarKey = `seed/avatars/${seed.email}.png`;
  await uploadFile(seed.profile.avatarFile, avatarKey);

  // 4. Agent profile
  await db.insert(agentProfile).values({
    userId: user.id,
    slug: seed.profile.slug,
    previousSlugs: seed.profile.previousSlugs,
    displayName: seed.profile.displayName,
    bio: seed.profile.bio,
    specialty: seed.profile.specialty,
    city: seed.profile.city,
    avatarR2Key: avatarKey,
    palette: seed.profile.palette,
    languages: seed.profile.languages,
    personalWhatsappE164: seed.profile.personalWhatsappE164,
  });

  // 6. Whatsapp session
  await db.insert(whatsappSessions).values({
    userId: user.id,
    workJid: seed.whatsapp.workJid ?? null,
    lastConnectedAt: seed.whatsapp.paired ? dateDaysAgo(1) : null,
    lastDisconnectReason: seed.whatsapp.paired ? null : 'never_paired',
  });

  // 8. Listings + photos
  const listingIdBySlug = new Map<string, string>();
  for (const L of seed.listings) {
    // UX-REVIEW-2026-05-23 H5 — defensive idempotency gate for is_sample
    // rows. `nukeAgent` already deletes every listing for this user above,
    // so this check is normally a no-op; we keep it because the task spec
    // explicitly requires `WHERE is_sample = true AND user_id = $1` to
    // protect against future refactors that might split sample seeding
    // out of the nuke-and-reinsert path.
    if (L.isSample) {
      const [existingSample] = await db
        .select({ id: listings.id })
        .from(listings)
        .where(and(eq(listings.userId, user.id), eq(listings.isSample, true)))
        .limit(1);
      if (existingSample) {
        process.stdout.write(`  ↺ sample already exists for ${seed.email}; skipping ${L.slug}\n`);
        listingIdBySlug.set(L.slug, existingSample.id);
        continue;
      }
    }
    const [row] = await db.insert(listings).values({
      userId: user.id,
      slug: L.slug,
      status: L.status,
      addressFull: L.addressFull,
      addressPublicPart: L.addressPublicPart,
      priceCents: L.priceCents,
      currency: L.currency,
      market: L.market ?? null,
      fees: L.fees ?? [],
      beds: L.beds,
      baths: L.baths,
      m2: L.m2,
      amenities: L.amenities,
      descriptionLong: L.descriptionLong,
      notes: L.notes,
      fieldVisibility: L.fieldVisibility ?? {},
      isSample: L.isSample ?? false,
    }).returning();
    if (!row) throw new Error(`listing insert failed: ${L.slug}`);
    listingIdBySlug.set(L.slug, row.id);

    for (let i = 0; i < L.photos.length; i++) {
      const photoLocal = L.photos[i]!;
      const filename = photoLocal.split('/').pop() ?? `photo-${i}.png`;
      const key = `seed/listings/${seed.email}/${L.slug}/${String(i).padStart(2, '0')}-${filename}`;
      await uploadFile(photoLocal, key);
      await db.insert(listingPhotos).values({
        listingId: row.id,
        orderIndex: i,
        r2Key: key,
        isPublic: true,
        caption: null,
      });
    }
  }

  // 9. Conversations + messages + leads + 1 confirmed viewing today
  let seededTodayViewing = false;
  for (const C of seed.conversations) {
    const listingId = C.listingSlug ? (listingIdBySlug.get(C.listingSlug) ?? null) : null;
    const [conv] = await db.insert(conversations).values({
      userId: user.id,
      listingId,
      buyerJid: C.buyerJid,
      buyerName: C.buyerName,
      buyerLocale: C.buyerLocale,
      mode: C.mode,
      lastMessageAt: dateMinutesAgo(C.lastMessageOffsetMinutes),
    }).returning();
    if (!conv) throw new Error(`conversation insert failed: ${C.buyerJid}`);

    for (const M of C.messages) {
      await db.insert(messages).values({
        conversationId: conv.id,
        direction: M.direction,
        senderJid: M.direction === 'in' ? C.buyerJid : null,
        bodyText: M.body,
        aiMeta: M.aiMeta ?? null,
        createdAt: dateMinutesAgo(M.offsetMinutes),
      });
    }

    if (C.lead) {
      const lastMsgAt = dateMinutesAgo(C.lastMessageOffsetMinutes);
      await db.insert(leads).values({
        userId: user.id,
        conversationId: conv.id,
        listingId,
        buyerJid: C.buyerJid,
        state: C.lead.state,
        preferences: C.lead.preferences,
        lastUpdatedAt: lastMsgAt,
        lastMessageAt: lastMsgAt,
      });
    }

    if (!seededTodayViewing && listingId) {
      const { startAt, endAt } = todayViewingSlotUtc();
      await db.insert(viewings).values({
        userId: user.id,
        listingId,
        conversationId: conv.id,
        buyerJid: C.buyerJid,
        buyerName: C.buyerName,
        startAt,
        endAt,
        status: 'confirmed',
        source: 'public_page',
        decidedAt: dateMinutesAgo(Math.max(10, C.lastMessageOffsetMinutes)),
      });
      seededTodayViewing = true;
    }
  }

  process.stdout.write(`  ✓ ${seed.listings.length} listings · ${seed.conversations.length} conversations\n`);
}

async function main(): Promise<void> {
  process.stdout.write('Realtor dev seed — idempotent rebuild\n');

  // Holiday presets are DATA. Argentina is seeded first because it is the
  // current go-to-market; every other market is a matter of INSERTing rows,
  // with no code change anywhere. An unseeded market simply offers no presets.
  const AR_HOLIDAYS_2026: [string, string][] = [
    ['2026-01-01', 'Año Nuevo'],
    ['2026-02-16', 'Carnaval'],
    ['2026-02-17', 'Carnaval'],
    ['2026-03-24', 'Día Nacional de la Memoria'],
    ['2026-04-02', 'Día del Veterano y de los Caídos en Malvinas'],
    ['2026-04-03', 'Viernes Santo'],
    ['2026-05-01', 'Día del Trabajador'],
    ['2026-05-25', 'Día de la Revolución de Mayo'],
    ['2026-06-20', 'Paso a la Inmortalidad del General Belgrano'],
    ['2026-07-09', 'Día de la Independencia'],
    ['2026-12-08', 'Inmaculada Concepción de María'],
    ['2026-12-25', 'Navidad'],
  ];
  await db
    .insert(marketHolidayPresets)
    .values(
      AR_HOLIDAYS_2026.map(([localDate, name]) => ({ marketCode: 'AR', localDate, name })),
    )
    .onConflictDoNothing();

  for (const agent of AGENTS) {
    await seedAgent(agent);
  }
  await seedBrokerage();
  process.stdout.write('\nDone.\n');
  process.exit(0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('\nSeed failed:', err);
    process.exit(1);
  });
}
