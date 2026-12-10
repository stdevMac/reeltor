export const DEFAULT_MAX_VIDEO_WAITING_AGE_MS: number;
export const VIDEO_QUEUE_NAME: string;

export type HeartbeatHealthOk = {
  ok: true;
  at: string;
  ageMs: number;
  oldestVideoWaitMs: number | null;
};

export type HeartbeatHealthFail = {
  ok: false;
  reason: string;
};

export function evaluateWorkerHeartbeat(
  raw: string | null | undefined,
  opts?: {
    now?: number;
    maxAgeMs?: number;
    maxVideoWaitMs?: number;
  },
): HeartbeatHealthOk | HeartbeatHealthFail;
