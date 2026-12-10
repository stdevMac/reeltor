import { describe, expect, it, vi } from "vitest";
import {
  applyMarketingImageTreatment,
  type MarketingImageTreatmentDeps,
  type MarketingImageTreatmentInput,
} from "./image-treatment";

const base: MarketingImageTreatmentInput = {
  userId: "user-1",
  orgId: "org-1",
  listingId: "listing-1",
  photoId: "photo-1",
  sourceKey: "users/user-1/listings/photo.jpg",
  touchedUpKey: null,
  mode: "apply",
  preset: "marketing_clean",
};

function deps(
  overrides: Partial<MarketingImageTreatmentDeps> = {},
): MarketingImageTreatmentDeps {
  return {
    getObjectBuffer: vi.fn(async () => Buffer.from("source")),
    beforeProvider: vi.fn(async () => undefined),
    touchupImage: vi.fn(async () => ({
      bytes: Buffer.from("treated"),
      mimeType: "image/png",
    })),
    putObject: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("applyMarketingImageTreatment", () => {
  it("skips when treatment is off", async () => {
    const d = deps();
    const out = await applyMarketingImageTreatment({ ...base, mode: "off" }, d);

    expect(out).toEqual({
      ok: true,
      used: false,
      sourcePhotoKey: base.sourceKey,
      finalPhotoKey: base.sourceKey,
      treatedPhotoKey: null,
      preset: null,
      creditSpent: false,
    });
    expect(d.touchupImage).not.toHaveBeenCalled();
  });

  it("reuses an existing touched-up photo without calling provider", async () => {
    const d = deps();
    const out = await applyMarketingImageTreatment(
      { ...base, touchedUpKey: "users/user-1/listings/photo-ai.png" },
      d,
    );

    expect(out).toMatchObject({
      ok: true,
      used: true,
      finalPhotoKey: "users/user-1/listings/photo-ai.png",
      treatedPhotoKey: "users/user-1/listings/photo-ai.png",
      creditSpent: false,
    });
    expect(d.touchupImage).not.toHaveBeenCalled();
  });

  it("crosses the durable provider boundary immediately before touchup", async () => {
    const order: string[] = [];
    const d = deps({
      getObjectBuffer: vi.fn(async () => {
        order.push("read");
        return Buffer.from("source");
      }),
      beforeProvider: vi.fn(async () => {
        order.push("provider-start");
      }),
      touchupImage: vi.fn(async () => {
        order.push("model");
        return { bytes: Buffer.from("treated"), mimeType: "image/png" };
      }),
      putObject: vi.fn(async () => {
        order.push("upload");
      }),
    });

    const out = await applyMarketingImageTreatment(base, d);

    expect(out).toMatchObject({
      ok: true,
      used: true,
      preset: "marketing_clean",
    });
    expect(order).toEqual(["read", "provider-start", "model", "upload"]);
  });

  it("returns treatment_failed on deterministic provider or upload failures", async () => {
    const modelFail = deps({
      touchupImage: vi.fn(async () => {
        throw Object.assign(new Error("provider status 400"), { status: 400 });
      }),
    });
    await expect(
      applyMarketingImageTreatment(base, modelFail),
    ).resolves.toEqual({ ok: false, error: "treatment_failed" });

    const uploadFail = deps({
      putObject: vi.fn(async () => {
        throw new Error("upload failed");
      }),
    });
    await expect(
      applyMarketingImageTreatment(base, uploadFail),
    ).resolves.toEqual({ ok: false, error: "treatment_failed" });
  });

  it("does not downgrade a lost provider response", async () => {
    const d = deps({
      touchupImage: vi.fn(async () => {
        throw new TypeError("provider response was lost");
      }),
    });

    await expect(applyMarketingImageTreatment(base, d)).rejects.toMatchObject({
      name: "MarketingImageTreatmentProviderOutcomeUnknown",
    });
  });
});
