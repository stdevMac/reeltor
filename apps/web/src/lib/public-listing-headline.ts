interface PublicListingHeadlineInput {
  disposition?: string | null;
  neighborhood?: string | null;
  fallbackTitle: string;
}

function clean(value?: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function publicListingHeadline({
  disposition,
  neighborhood,
  fallbackTitle,
}: PublicListingHeadlineInput): string {
  const safeTitle = clean(fallbackTitle) ?? 'Listing';
  const label = clean(disposition);
  if (!label) return safeTitle;

  const place = clean(neighborhood) ?? (safeTitle !== label ? safeTitle : null);
  return place ? `${label} · ${place}` : label;
}
