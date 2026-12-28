/** The words for every reason the listing form can be refused. */
export const saveErrors = (tListingsNew: (key: string) => string) =>
  Object.fromEntries(
    [
      'invalid_input',
      'create_failed',
      'listing_limit_exceeded',
      'title_too_long',
      'viewer_read_only',
      'generic',
    ].map((code) => [code, tListingsNew(`error.${code}`)]),
  );
