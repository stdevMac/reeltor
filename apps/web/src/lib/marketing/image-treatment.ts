import { classifyProviderFailure } from "@/lib/provider-mutation";
import { WorkspaceMutationViewerError } from "@reeltor/db";

export class MarketingImageTreatmentProviderOutcomeUnknown extends Error {
  constructor() {
    super("premium image treatment provider outcome is unknown");
    this.name = "MarketingImageTreatmentProviderOutcomeUnknown";
  }
}

export type MarketingImageTreatmentMode = "off" | "ask" | "apply";

export type MarketingImageTreatmentPreset =
  | "marketing_clean"
  | "marketing_warm"
  | "marketing_exterior";

export interface MarketingImageTreatmentInput {
  userId: string;
  orgId: string | null;
  /** Unique package id so a failed attempt never deletes a prior treatment. */
  artifactId?: string;
  listingId: string;
  photoId: string;
  sourceKey: string;
  touchedUpKey?: string | null;
  mode: MarketingImageTreatmentMode;
  preset: MarketingImageTreatmentPreset;
}

export type MarketingImageTreatmentResult =
  | {
      ok: true;
      used: boolean;
      sourcePhotoKey: string;
      finalPhotoKey: string;
      treatedPhotoKey: string | null;
      preset: MarketingImageTreatmentPreset | null;
      creditSpent: boolean;
      /** Actual ledger ref used when creditSpent (generation-scoped). */
      spendRef?: string;
    }
  | {
      ok: false;
      error:
        | "insufficient_touchup_credits"
        | "touchup_cap_reached"
        | "team_access_revoked"
        | "team_subscription_required"
        | "subscription_required"
        | "viewer_read_only"
        | "treatment_failed";
    };

export interface MarketingImageTreatmentDeps {
  getObjectBuffer(key: string): Promise<Buffer>;
  /** Cross the durable authority boundary immediately before model egress. */
  beforeProvider(): Promise<void>;
  touchupImage(input: {
    imageBytes: Buffer;
    filename: string;
    customPrompt: string;
  }): Promise<{ bytes: Buffer; mimeType: string }>;
  putObject(key: string, bytes: Buffer, contentType: string): Promise<void>;
}

const PROMPTS: Record<MarketingImageTreatmentPreset, string> = {
  marketing_clean:
    "Prepare this real-estate photo for a premium marketing post. Clean minor distractions, improve exposure and color balance naturally, keep the architecture, room layout, view, fixtures, and camera angle unchanged. Do not add furniture or invent features.",
  marketing_warm:
    "Prepare this real-estate photo for a warm lifestyle marketing post. Improve natural light, warmth, contrast, and polish while preserving the exact architecture, room layout, view, fixtures, and camera angle. Do not add furniture or invent features.",
  marketing_exterior:
    "Prepare this real-estate exterior photo for a premium marketing post. Improve sky, light, contrast, and curb appeal naturally while preserving the building, landscaping, perspective, and all permanent features. Do not add amenities or change the property.",
};

function treatmentKey(input: MarketingImageTreatmentInput): string {
  const attemptPath = input.artifactId ? `${input.artifactId}/` : "";
  return `users/${input.userId}/marketing/${input.listingId}/treatments/${attemptPath}${input.photoId}.${input.preset}.png`;
}

/** Logical spend/refund base ref for marketing premium treatment. */
export function marketingTouchupSpendRef(
  photoId: string,
  preset: MarketingImageTreatmentPreset,
): string {
  return `marketing-touchup:${photoId}:${preset}`;
}

function spendBaseRef(input: MarketingImageTreatmentInput): string {
  return marketingTouchupSpendRef(input.photoId, input.preset);
}

export async function applyMarketingImageTreatment(
  input: MarketingImageTreatmentInput,
  deps: MarketingImageTreatmentDeps,
): Promise<MarketingImageTreatmentResult> {
  if (input.touchedUpKey) {
    return {
      ok: true,
      used: true,
      sourcePhotoKey: input.sourceKey,
      finalPhotoKey: input.touchedUpKey,
      treatedPhotoKey: input.touchedUpKey,
      preset: null,
      creditSpent: false,
    };
  }

  if (input.mode !== "apply") {
    return {
      ok: true,
      used: false,
      sourcePhotoKey: input.sourceKey,
      finalPhotoKey: input.sourceKey,
      treatedPhotoKey: null,
      preset: null,
      creditSpent: false,
    };
  }

  const key = treatmentKey(input);

  try {
    const source = await deps.getObjectBuffer(input.sourceKey);
    await deps.beforeProvider();
    let treated: Awaited<ReturnType<MarketingImageTreatmentDeps["touchupImage"]>>;
    try {
      treated = await deps.touchupImage({
        imageBytes: source,
        filename: input.sourceKey,
        customPrompt: PROMPTS[input.preset],
      });
    } catch (err) {
      if (classifyProviderFailure(err) === "outcome_unknown") {
        throw new MarketingImageTreatmentProviderOutcomeUnknown();
      }
      throw err;
    }
    await deps.putObject(key, treated.bytes, treated.mimeType);
    return {
      ok: true,
      used: true,
      sourcePhotoKey: input.sourceKey,
      finalPhotoKey: key,
      treatedPhotoKey: key,
      preset: input.preset,
      creditSpent: false,
    };
  } catch (err) {
    if (err instanceof MarketingImageTreatmentProviderOutcomeUnknown) {
      throw err;
    }
    if (err instanceof WorkspaceMutationViewerError) throw err;
    return { ok: false, error: "treatment_failed" };
  }
}
