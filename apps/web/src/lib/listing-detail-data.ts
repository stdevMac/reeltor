/** Chooses the minimal read model before any expensive listing-detail work starts. */
export async function loadListingDetailData<TSample, TReal>(
  isSample: boolean,
  loaders: { sample: () => Promise<TSample>; real: () => Promise<TReal> },
): Promise<{ kind: 'sample'; preview: TSample } | { kind: 'real'; data: TReal }> {
  if (isSample) return { kind: 'sample', preview: await loaders.sample() };
  return { kind: 'real', data: await loaders.real() };
}
