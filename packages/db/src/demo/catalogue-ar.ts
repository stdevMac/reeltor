import type { DemoListingCopy, DemoVideoLang, MarketCatalogue, WebLocale } from './market-catalogue';

const PHOTOS = (n: number, listing: string): string[] =>
  Array.from({ length: n }, (_, i) => `seed/demo/ar/${listing}/photo-${i + 1}.jpg`);

// Each demo listing has the same video pre-rendered in every supported
// language (es/en/pt). Keys mirror the R2 layout seed/demo/ar/<slug>/<lang>.mp4.
const VIDEOS = (listing: string): Partial<Record<DemoVideoLang, string>> => ({
  es: `seed/demo/ar/${listing}/es.mp4`,
  en: `seed/demo/ar/${listing}/en.mp4`,
  pt: `seed/demo/ar/${listing}/pt.mp4`,
});

function trilingual(
  es: DemoListingCopy,
  en: DemoListingCopy,
  pt: DemoListingCopy,
): Record<WebLocale, DemoListingCopy> {
  return { 'es-AR': es, en, 'pt-BR': pt };
}

export const CATALOGUE_AR: MarketCatalogue = {
  market: 'AR',
  webLocale: 'es-AR',
  listings: [
    {
      slug: 'demo-palermo-soho-loft',
      status: 'active',
      copy: trilingual(
        {
          addressFull: 'Honduras 4800, Palermo Soho, CABA',
          addressPublicPart: 'Palermo Soho, CABA',
          neighborhood: 'Palermo Soho',
          descriptionLong:
            'Loft luminoso en el corazón de Palermo Soho, a pasos de Plaza Serrano. Ideal para parejas o inversión. Cocina integrada, balcón con vista abierta.',
          amenities: ['Balcón', 'Cocina integrada', 'Pet friendly'],
        },
        {
          addressFull: 'Honduras 4800, Palermo Soho, Buenos Aires',
          addressPublicPart: 'Palermo Soho, Buenos Aires',
          neighborhood: 'Palermo Soho',
          descriptionLong:
            'Bright loft in the heart of Palermo Soho, steps from Plaza Serrano. Ideal for couples or investment. Open kitchen and balcony with open views.',
          amenities: ['Balcony', 'Open kitchen', 'Pet friendly'],
        },
        {
          addressFull: 'Honduras 4800, Palermo Soho, Buenos Aires',
          addressPublicPart: 'Palermo Soho, Buenos Aires',
          neighborhood: 'Palermo Soho',
          descriptionLong:
            'Loft luminoso no coração de Palermo Soho, a poucos passos da Plaza Serrano. Ideal para casais ou investimento. Cozinha integrada e varanda com vista aberta.',
          amenities: ['Varanda', 'Cozinha integrada', 'Pet friendly'],
        },
      ),
      priceCents: 24_500_000_00, // ARS
      currency: 'ARS',
      operationType: 'sale',
      propertyType: 'apartment',
      beds: 2,
      baths: 1,
      m2: 68,
      photos: PHOTOS(5, 'demo-palermo-soho-loft'),
      videosByLang: VIDEOS('demo-palermo-soho-loft'),
      acceptsViewings: true,
    },
    {
      slug: 'demo-recoleta-clasico',
      status: 'active',
      copy: trilingual(
        {
          addressFull: 'Av. Callao 1200, Recoleta, CABA',
          addressPublicPart: 'Recoleta, CABA',
          neighborhood: 'Recoleta',
          descriptionLong:
            'Clásico recoleta de 3 ambientes con detalles de época, pisos de pinotea y excelente luz. Edificio con portero las 24 horas.',
          amenities: ['Portero', 'Pisos de madera', 'Dependencia'],
        },
        {
          addressFull: 'Av. Callao 1200, Recoleta, Buenos Aires',
          addressPublicPart: 'Recoleta, Buenos Aires',
          neighborhood: 'Recoleta',
          descriptionLong:
            'Classic Recoleta 3-bedroom with period details, hardwood floors, and excellent light. Building with 24-hour doorman.',
          amenities: ['Doorman', 'Hardwood floors', 'Maid room'],
        },
        {
          addressFull: 'Av. Callao 1200, Recoleta, Buenos Aires',
          addressPublicPart: 'Recoleta, Buenos Aires',
          neighborhood: 'Recoleta',
          descriptionLong:
            'Clássico de Recoleta com 3 dormitórios, detalhes de época, pisos de madeira e excelente luz. Prédio com porteiro 24 horas.',
          amenities: ['Porteiro', 'Pisos de madeira', 'Dependência'],
        },
      ),
      priceCents: 320_000_00, // USD
      currency: 'USD',
      operationType: 'sale',
      propertyType: 'apartment',
      beds: 3,
      baths: 2,
      m2: 110,
      photos: PHOTOS(5, 'demo-recoleta-clasico'),
      videosByLang: VIDEOS('demo-recoleta-clasico'),
      acceptsViewings: true,
    },
    {
      slug: 'demo-belgrano-r-casa',
      status: 'active',
      copy: trilingual(
        {
          addressFull: 'Juramento 2500, Belgrano R, CABA',
          addressPublicPart: 'Belgrano R, CABA',
          neighborhood: 'Belgrano R',
          descriptionLong:
            'Casa familiar en Belgrano R con jardín, parrilla y cochera para dos autos. Zona residencial y arbolada, cerca de colegios.',
          amenities: ['Jardín', 'Cochera', 'Parrilla'],
        },
        {
          addressFull: 'Juramento 2500, Belgrano R, Buenos Aires',
          addressPublicPart: 'Belgrano R, Buenos Aires',
          neighborhood: 'Belgrano R',
          descriptionLong:
            'Family home in Belgrano R with garden, BBQ, and garage for two cars. Quiet leafy residential area near schools.',
          amenities: ['Garden', 'Garage', 'BBQ'],
        },
        {
          addressFull: 'Juramento 2500, Belgrano R, Buenos Aires',
          addressPublicPart: 'Belgrano R, Buenos Aires',
          neighborhood: 'Belgrano R',
          descriptionLong:
            'Casa familiar em Belgrano R com jardim, churrasqueira e garagem para dois carros. Zona residencial arborizada, perto de escolas.',
          amenities: ['Jardim', 'Garagem', 'Churrasqueira'],
        },
      ),
      priceCents: 540_000_00, // USD
      currency: 'USD',
      operationType: 'sale',
      propertyType: 'house',
      beds: 4,
      baths: 3,
      m2: 220,
      photos: PHOTOS(5, 'demo-belgrano-r-casa'),
      videosByLang: VIDEOS('demo-belgrano-r-casa'),
      acceptsViewings: true,
    },
    {
      slug: 'demo-palermo-hollywood-alquiler',
      status: 'active',
      copy: trilingual(
        {
          addressFull: 'Bonpland 1700, Palermo Hollywood, CABA',
          addressPublicPart: 'Palermo Hollywood, CABA',
          neighborhood: 'Palermo Hollywood',
          descriptionLong:
            'Monoambiente amoblado en Palermo Hollywood, listo para entrar. Ideal para alquiler temporario o profesionales.',
          amenities: ['Amoblado', 'Laundry', 'Wi-Fi'],
        },
        {
          addressFull: 'Bonpland 1700, Palermo Hollywood, Buenos Aires',
          addressPublicPart: 'Palermo Hollywood, Buenos Aires',
          neighborhood: 'Palermo Hollywood',
          descriptionLong:
            'Furnished studio in Palermo Hollywood, move-in ready. Ideal for short-term rental or professionals.',
          amenities: ['Furnished', 'Laundry', 'Wi-Fi'],
        },
        {
          addressFull: 'Bonpland 1700, Palermo Hollywood, Buenos Aires',
          addressPublicPart: 'Palermo Hollywood, Buenos Aires',
          neighborhood: 'Palermo Hollywood',
          descriptionLong:
            'Studio mobiliado em Palermo Hollywood, pronto para morar. Ideal para aluguel temporário ou profissionais.',
          amenities: ['Mobiliado', 'Lavanderia', 'Wi-Fi'],
        },
      ),
      priceCents: 850_000_00, // ARS / month
      currency: 'ARS',
      operationType: 'rent',
      propertyType: 'apartment',
      beds: 1,
      baths: 1,
      m2: 45,
      photos: PHOTOS(4, 'demo-palermo-hollywood-alquiler'),
      videosByLang: VIDEOS('demo-palermo-hollywood-alquiler'),
      rentalRequirements: {
        guaranteeType: 'propietaria_o_seguro',
        incomeMultiple: 3,
        notes: 'Garantía propietaria en CABA o seguro de caución. Recibo de sueldo o monotributo.',
      },
      acceptsViewings: true,
    },
    {
      slug: 'demo-villa-crespo-ph',
      status: 'active',
      copy: trilingual(
        {
          addressFull: 'Vera 600, Villa Crespo, CABA',
          addressPublicPart: 'Villa Crespo, CABA',
          neighborhood: 'Villa Crespo',
          descriptionLong:
            'PH al frente en Villa Crespo, sin expensas, con terraza propia. Excelente oportunidad para refaccionar a gusto.',
          amenities: ['Terraza propia', 'Sin expensas', 'Frente'],
        },
        {
          addressFull: 'Vera 600, Villa Crespo, Buenos Aires',
          addressPublicPart: 'Villa Crespo, Buenos Aires',
          neighborhood: 'Villa Crespo',
          descriptionLong:
            'Front PH in Villa Crespo with private terrace and no HOA fees. Excellent opportunity to renovate to taste.',
          amenities: ['Private terrace', 'No HOA fees', 'Street-facing'],
        },
        {
          addressFull: 'Vera 600, Villa Crespo, Buenos Aires',
          addressPublicPart: 'Villa Crespo, Buenos Aires',
          neighborhood: 'Villa Crespo',
          descriptionLong:
            'PH de frente em Villa Crespo, sem condomínio, com terraço próprio. Excelente oportunidade para reformar ao seu gosto.',
          amenities: ['Terraço próprio', 'Sem condomínio', 'De frente'],
        },
      ),
      priceCents: 195_000_00, // USD
      currency: 'USD',
      operationType: 'sale',
      propertyType: 'ph',
      beds: 2,
      baths: 1,
      m2: 72,
      photos: PHOTOS(4, 'demo-villa-crespo-ph'),
      videosByLang: VIDEOS('demo-villa-crespo-ph'),
      acceptsViewings: true,
    },
  ],
  // Mon-Fri 10:00-18:00 (minutes from midnight). weekday 1..5.
  availability: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: 600, endMinute: 1080 })),
  agent: {
    bio:
      'Realtor responde a tus compradores en WhatsApp 24/7: contesta preguntas, califica leads y agenda visitas en tu lugar. Estas son propiedades de ejemplo para que veas exactamente cómo se ve y cómo trabaja.',
    specialty: 'Departamentos y casas en CABA',
    city: 'Buenos Aires',
    licenseNumber: 'CUCICBA — demostración',
    areasServed: ['Palermo', 'Recoleta', 'Belgrano', 'Villa Crespo'],
    businessHours: 'Lun a Vie, 10:00–18:00',
    instagramHandle: 'reeltor',
    tiktokHandle: 'reeltor',
    avatarR2Key: 'seed/demo/ar/agent-avatar.png',
  },
};
