-- The agent's own name for a listing. Until now it was only used for the slug.
ALTER TABLE "listings" ADD COLUMN IF NOT EXISTS "title" text;

-- Sizes are stored in m². Whole numbers could not hold a size entered in ft²:
-- 1,650 ft² came back as 1,647. Existing values keep their value.
ALTER TABLE "listings"
  ALTER COLUMN "m2" TYPE double precision,
  ALTER COLUMN "m2_covered" TYPE double precision;

-- 2.5 baths is a normal count in the US and Mexico.
ALTER TABLE "listings"
  ALTER COLUMN "baths" TYPE double precision;

-- The Spanish and Portuguese form called the rooftop button "Terraza" and
-- "Terraço". Terraces have their own now, so those agents meant that one.
UPDATE "listings" l
SET "amenities" = (
  SELECT jsonb_agg(CASE WHEN a.v = '"rooftop"'::jsonb THEN '"terrace"'::jsonb ELSE a.v END ORDER BY a.n)
  FROM jsonb_array_elements(l."amenities") WITH ORDINALITY AS a(v, n)
)
FROM "users" u
WHERE u."id" = l."user_id"
  AND u."locale" IN ('es-AR', 'pt-BR')
  AND jsonb_typeof(l."amenities") = 'array'
  AND l."amenities" @> '["rooftop"]'::jsonb
  AND NOT l."amenities" @> '["terrace"]'::jsonb;
