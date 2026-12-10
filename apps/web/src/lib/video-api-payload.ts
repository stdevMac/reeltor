/**
 * GET /api/videos/:id hydrates the agent dashboard poller and download
 * buttons. Explicit allowlist so a new `videos` / `job_steps` column cannot
 * leak into the JSON bag. `creditOperationToken` is the hold-settlement
 * secret; `creditOperationKey` is the ledger operation id; `sourcePhotos`
 * and R2 keys are storage paths the poller never needs. The route also
 * column-selects so those secrets never enter the handler. Accept/regenerate
 * load secrets from the DB. List was deleted for the same class of leak.
 */

export type PublicVideoPoll = {
  id: string;
  status: string;
  error: string | null;
  errorDisplay: string | null;
};

export type PublicJobStep = {
  step: string;
  status: string;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
  error: string | null;
};

export function toPublicVideoPoll(video: {
  id: string;
  status: string;
  error: string | null;
  errorDisplay?: string | null;
}): PublicVideoPoll {
  return {
    id: video.id,
    status: video.status,
    error: video.error,
    errorDisplay: video.errorDisplay ?? null,
  };
}

export function toPublicJobSteps(
  steps: ReadonlyArray<{
    step: string;
    status: string;
    startedAt: Date | string | null;
    completedAt: Date | string | null;
    error: string | null;
  }>,
): PublicJobStep[] {
  return steps.map((s) => ({
    step: s.step,
    status: s.status,
    startedAt: s.startedAt,
    completedAt: s.completedAt,
    error: s.error,
  }));
}
