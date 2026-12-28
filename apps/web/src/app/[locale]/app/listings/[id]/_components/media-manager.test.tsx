// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ConfirmButton reads common.actionFailed via next-intl; unit tests here don't
// mount NextIntlClientProvider.
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    key === "actionFailed" ? "Something went wrong. Try again." : key,
}));
vi.mock("@/components/instance-provider", () => ({
  useInstanceConfig: () => ({
    capabilities: { ai: true, tts: false, veo: false, telegram: false, whatsapp: false, email: false, googleOAuth: false, googleCalendar: false },
  }),
}));

const search = vi.hoisted(() => ({ value: "" }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search.value),
  useRouter: () => ({ replace: vi.fn(), refresh }),
}));

import { MediaManager, type MediaManagerLabels } from "./media-manager";
import type { Photo } from "./media-types";

const labels: MediaManagerLabels = {
  title: "Photos",
  empty: "No photos",
  upload: "Upload",
  uploading: "Uploading...",
  importFromUrl: "Import from portal link",
  importFromUrlHint: "We pull the photos from the portal page.",
  portalImport: {
    importing: "Bringing photos",
    failed: "Portal photos failed",
    noPhotos: "No portal photos",
    timeout: "Portal photos timed out",
  },
  portalPaste: {
    title: "Paste a portal link",
    description: "Zonaprop, Bayut and more.",
    placeholder: "https://",
    submit: "Import",
    submitting: "Importing",
    errors: {
      unsupportedSource: "x",
      network: "x",
      failed: "x",
      empty: "x",
      limitExceeded: "x",
      upgradeCta: "x",
      viewerReadOnly: "x",
    },
  },
  delete: "Delete",
  deleteAria: "Delete this photo",
  deleteConfirm: "Delete this photo?",
  confirmAction: "Delete",
  cancel: "Cancel",
  makePublic: "Public",
  makePrivate: "Private",
  touchupErr: "Touch-up failed",
  aiBadge: "AI",
  presets: {
    declutter: "Declutter",
    sky_replace: "Sky replace",
    virtual_stage: "Virtual stage",
    blemish_removal: "Blemish removal",
  },
  fileTooLargeTemplate: "__NAME__ is too large",
  unsupportedTypeTemplate: "__NAME__ is not supported",
  tooManyAtOnce: "Too many",
  uploadUrlFailed: "Upload URL failed",
  r2UploadFailedTemplate: "Upload failed __STATUS__",
  registerFailed: "Register failed",
  loadError: "Load failed",
  retry: "Retry",
  roomTagLabels: {
    general: "General",
    kitchen: "Kitchen",
    bathroom: "Bathroom",
    bedroom: "Bedroom",
    living: "Living room",
    dining: "Dining room",
    balcony: "Balcony",
    hallway: "Hallway",
    exterior: "Exterior",
    pool: "Pool",
    garage: "Garage",
    laundry: "Laundry",
    closet: "Closet",
    office: "Office",
  },
  roomTagSelect: "Room",
  classify: "Classify",
  classifying: "Classifying...",
  classificationPending: "Classification pending",
  classificationNeedsModel: "Pick the room yourself",
  classificationFailed: "Classification failed",
  classificationErrorRetryable: "The category could not be generated.",
  classificationErrorReview: "This result needs support review.",
  classificationRetryHint: "Retry classification",
  classificationReviewHint: "Choose the room manually while support reviews it.",
  reorderHint: "Drag to reorder",
  reorderError: "Reorder failed",
  enlarge: "View larger",
  closeViewer: "Close",
  prevPhoto: "Previous photo",
  nextPhoto: "Next photo",
  categoryAll: "All",
  setCover: "Set as cover",
  cover: "Cover",
  aiImprovements: "Suggest with AI",
  before: "Before",
  after: "After",
  revertTouchup: "Undo AI edit",
  revertTouchupConfirm: "Remove the AI version?",
  emptyEditor: "Choose a photo",
  tagError: "Tag failed",
  classifyPartial: "__COUNT__ failed",
  classifyCapReached: "Monthly AI tagging used up",
  downloadFlyer: "Download flyer",
  downloadFlyerBusy: "Building flyer…",
  downloadFlyerError: "Flyer failed",
  touchupErrCredits: "Out of touch-up credits",
  touchupErrPlan: "Subscription required",
  touchupErrRateLimited: "Too many touch-ups",
  touchupErrCap: "Monthly cap of __CAP__ reached",
  touchupPending: "Touch-up still processing",
  touchupGetCredits: "Get more credits",
  visibilityError: "Visibility change failed",
  deleteError: "Delete failed",
  viewerReadOnly: "View-only role cannot change photos",
  teamAccessRevoked: "Team access changed",
  teamSubscriptionRequired: "Team owner must renew",
  revertError: "Could not undo AI edit",
};

function photo(id: string, orderIndex: number): Photo {
  return {
    id,
    r2Key: `${id}.jpg`,
    caption: null,
    isPublic: true,
    orderIndex,
    touchedUpR2Key: null,
    url: `https://example.test/${id}.jpg`,
    touchedUrl: null,
    roomTag: null,
    classificationStatus: "pending",
    classificationError: null,
    classifiedAt: null,
  };
}

function json(data: unknown): Response {
  return {
    ok: true,
    json: async () => data,
  } as Response;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MediaManager", () => {
  beforeEach(() => {
    Element.prototype.scrollBy = vi.fn();
  });

  it("renders server-provided photos immediately before the client refresh completes", async () => {
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>(() => {
          // Keep the refresh pending: server-hydrated photos should still render.
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <MediaManager
        listingId="listing-1"
        labels={labels}
        initialPhotos={[photo("cover", 0), photo("second", 1)]}
      />,
    );

    expect(screen.getByText("Photos")).toBeTruthy();
    expect(container.querySelectorAll("ul button[aria-pressed]").length).toBe(
      2,
    );
    expect(screen.queryByText("No photos")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/listings/listing-1/photos");
  });

  it("never renders raw internal classification errors", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => {})),
    );
    const failedPhoto = {
      ...photo("failed", 0),
      classificationStatus: "failed" as const,
      classificationError:
        "OpenRouter HTTP 500: upstream request id secret-provider-detail",
    };

    render(
      <MediaManager
        listingId="listing-1"
        labels={labels}
        initialPhotos={[failedPhoto]}
      />,
    );

    expect(document.body.textContent).toContain(labels.classificationFailed);
    expect(document.body.textContent).not.toMatch(
      /OpenRouter|secret-provider-detail/i,
    );
  });

  it("passes the one-time presign intent when registering an uploaded photo", async () => {
    const registerBodies: unknown[] = [];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/listings/listing-1/photos" && method === "GET") {
          return json({ photos: [] });
        }
        if (url === "/api/upload-url") {
          return json({
            key: "uploads/u1/new.jpg",
            url: "https://r2.example.test/put",
            intentToken: "11111111-1111-4111-8111-111111111111",
          });
        }
        if (url === "https://r2.example.test/put") return json({});
        if (url === "/api/listings/listing-1/photos" && method === "POST") {
          registerBodies.push(JSON.parse(String(init?.body ?? "{}")));
          return json({ photo: photo("new", 0) });
        }
        return json({ photos: [] });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(
      <MediaManager listingId="listing-1" labels={labels} />,
    );
    const input = container.querySelector('input[type="file"]');
    expect(input).toBeTruthy();

    fireEvent.change(input!, {
      target: {
        files: [new File(["photo"], "new.jpg", { type: "image/jpeg" })],
      },
    });

    await waitFor(() => expect(registerBodies).toHaveLength(1));
    expect(registerBodies[0]).toEqual({
      r2Key: "uploads/u1/new.jpg",
      intentToken: "11111111-1111-4111-8111-111111111111",
    });
  });

  it("keeps rapid visibility and room edits when the edited photo is set as cover", async () => {
    let serverPhotos = [photo("cover", 0), photo("second", 1)];
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/listings/listing-1/photos" && method === "GET") {
          return json({ photos: serverPhotos });
        }
        if (url.endsWith("/photos/second") && method === "PATCH") {
          const body = JSON.parse(String(init?.body ?? "{}")) as Partial<Photo>;
          serverPhotos = serverPhotos.map((p) =>
            p.id === "second"
              ? {
                  ...p,
                  ...body,
                  classificationStatus: body.roomTag
                    ? "classified"
                    : p.classificationStatus,
                }
              : p,
          );
          return json({ photo: serverPhotos.find((p) => p.id === "second") });
        }
        if (url.endsWith("/photos/reorder") && method === "PATCH") {
          const { photoIds } = JSON.parse(String(init?.body ?? "{}")) as {
            photoIds: string[];
          };
          serverPhotos = photoIds.map((id, index) => ({
            ...serverPhotos.find((p) => p.id === id)!,
            orderIndex: index,
          }));
          return json({ ok: true });
        }
        return json({ ok: true });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(
      <MediaManager listingId="listing-1" labels={labels} />,
    );

    await screen.findByText("Photos");
    await waitFor(() => {
      expect(container.querySelectorAll("ul button[aria-pressed]").length).toBe(
        2,
      );
    });

    const thumbs = container.querySelectorAll("ul button[aria-pressed]");
    fireEvent.click(thumbs[1]!);

    fireEvent.change(screen.getByLabelText("Room"), {
      target: { value: "kitchen" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Public" }));
    fireEvent.click(screen.getByRole("button", { name: "Set as cover" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Private" })).toBeTruthy();
    });
    expect((screen.getByLabelText("Room") as HTMLSelectElement).value).toBe(
      "kitchen",
    );
  });

  it("renders sample listing photos as read-only media without paid or destructive controls", () => {
    const ReadOnlyMediaManager = MediaManager as unknown as (
      props: Parameters<typeof MediaManager>[0] & { readOnly: boolean },
    ) => ReturnType<typeof MediaManager>;

    const samplePhoto = {
      ...photo("sample-cover", 0),
      url: null,
      touchedUrl: null,
    };

    render(
      <ReadOnlyMediaManager
        listingId="sample-listing"
        labels={labels}
        initialPhotos={[samplePhoto]}
        readOnly
      />,
    );

    expect(screen.queryByText(labels.upload)).toBeNull();
    expect(screen.queryByText(labels.classify)).toBeNull();
    expect(screen.queryByText(labels.aiImprovements)).toBeNull();
    expect(
      screen.queryByRole("button", { name: labels.makePublic }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: labels.setCover })).toBeNull();
    expect(screen.queryByText(labels.delete)).toBeNull();
    expect(screen.queryByLabelText(labels.reorderHint)).toBeNull();
    expect(document.querySelector('img[src*="seed/sample"]')).toBeNull();
  });

  it("photo delete is two-step: no DELETE request until the confirm click", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") return json({ ok: true });
        return json({ photos: [photo("p1", 0)] });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <MediaManager
        listingId="l1"
        labels={{ ...labels, confirmAction: "Yes, delete" }}
        initialPhotos={[photo("p1", 0)]}
      />,
    );

    // First click arms the confirm; nothing is deleted yet.
    fireEvent.click(screen.getByRole("button", { name: /delete/i }));
    expect(screen.getByText("Delete this photo?")).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => (init as RequestInit | undefined)?.method === "DELETE",
      ),
    ).toBe(false);

    // Second (confirm) click fires the DELETE.
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete" }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => (init as RequestInit | undefined)?.method === "DELETE",
        ),
      ).toBe(true),
    );
  });

  it("maps 402 insufficient_touchup_credits to localized copy with a billing link", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/touchup")) {
        return {
          ok: false,
          status: 402,
          json: async () => ({ error: "insufficient_touchup_credits" }),
        } as Response;
      }
      return json({ photos: [photo("p1", 0)] });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <MediaManager
        listingId="l1"
        labels={labels}
        initialPhotos={[photo("p1", 0)]}
        billingHref="/en/app/billing"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Declutter" }));
    await waitFor(() =>
      expect(screen.getByText("Out of touch-up credits")).toBeTruthy(),
    );
    expect(screen.queryByText("insufficient_touchup_credits")).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Get more credits" })
        .getAttribute("href"),
    ).toBe("/en/app/billing");
  });

  it("a 202 concurrent-duplicate touch-up shows the pending notice, not silent success", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/touchup")) {
        return {
          ok: true,
          status: 202,
          json: async () => ({ status: "pending" }),
        } as Response;
      }
      return json({ photos: [photo("p1", 0)] });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <MediaManager
        listingId="l1"
        labels={labels}
        initialPhotos={[photo("p1", 0)]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sky replace" }));
    await waitFor(() =>
      expect(screen.getByText("Touch-up still processing")).toBeTruthy(),
    );
  });

  it("reloads the publish button after a photo is made public", async () => {
    refresh.mockClear();
    const hidden = { ...photo("p1", 0), isPublic: false };
    vi.stubGlobal("fetch", vi.fn(async () => json({ photos: [hidden] })));
    render(
      <MediaManager listingId="l1" labels={labels} initialPhotos={[hidden]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Private" }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("a failed visibility toggle reverts AND tells the user why", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PATCH")
          return { ok: false, status: 500, json: async () => ({}) } as Response;
        return json({ photos: [photo("p1", 0)] });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <MediaManager
        listingId="l1"
        labels={labels}
        initialPhotos={[photo("p1", 0)]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Public" }));
    await waitFor(() =>
      expect(screen.getByText("Visibility change failed")).toBeTruthy(),
    );
  });

  it("rolls back and explains a mutation when the connection drops", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "DELETE") throw new TypeError("Failed to fetch");
        return json({ photos: [photo("p1", 0)] });
      }),
    );
    render(
      <MediaManager listingId="l1" labels={labels} initialPhotos={[photo("p1", 0)]} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete this photo" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getByText("Delete failed")).toBeTruthy());
  });

  it("disables generative presets when no image model can run", () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ photos: [photo("p1", 0)] })));
    render(
      <MediaManager
        listingId="l1"
        labels={labels}
        initialPhotos={[photo("p1", 0)]}
        generativeEnabled={false}
      />,
    );
    expect(
      (screen.getByRole("button", { name: "Declutter" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("attaches the portal gallery named by ?photoImportId and drops the param", async () => {
    search.value = "tab=photos&photoImportId=imp-1";
    window.history.replaceState(null, "", "/en/app/listings/l1?tab=photos&photoImportId=imp-1");
    let attached = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/imp-1/status")) {
        return Response.json({ status: "succeeded", photoStatus: "done" });
      }
      if (url.endsWith("/photos/attach-import")) {
        attached = true;
        return Response.json({ attached: 1 });
      }
      return json({ photos: attached ? [photo("p9", 0)] : [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(<MediaManager listingId="l1" labels={labels} initialPhotos={[]} />);
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/listings/l1/photos/attach-import",
          expect.objectContaining({ body: JSON.stringify({ importId: "imp-1" }) }),
        ),
      );
      await waitFor(() => expect(window.location.search).toBe("?tab=photos"));
      expect(screen.queryByText("No photos")).toBeNull();
    } finally {
      search.value = "";
    }
  });
});
