// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VideoPanel } from "./video-panel";

const navState = vi.hoisted(() => ({
  locale: "en",
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ locale: navState.locale }),
  useRouter: () => ({ push: navState.push }),
}));

beforeEach(() => {
  navState.locale = "en";
  navState.push.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const labels = {
  panelTitle: "Property video",
  panelSubtitle: "Turn photos into a short video.",
  selectPhotosLabel: "Select photos",
  selectPhotosHint: "__COUNT__ selected",
  createVideo: "Create video",
  generate: "Generate",
  generating: "Generating",
  estimatedTime: "About 3 minutes",
  vibeLabel: "Vibe",
  vibeCinematic: "Cinematic",
  vibeWarm: "Warm",
  vibeModern: "Modern",
  voiceoverLabel: "Voiceover",
  voiceoverOn: "On",
  voiceoverOff: "Off",
  musicLabel: "Music",
  musicNone: "None",
  musicUpbeat: "Upbeat",
  musicElegant: "Elegant",
  musicModern: "Modern",
  musicCalm: "Calm",
  previewTitle: "Preview",
  voiceoverScript: "Script",
  closingCardPreview: "Closing card",
  profileNudge: "Complete your profile",
  errNoPhotos: "No photos",
  errNoPublicPhotos: "No public photos",
  errInProgress: "Video in progress",
  errInsufficient: "Not enough credits",
  errGeneric: "Could not generate",
  errCap: "Monthly cap of __CAP__ reached",
  viewerReadOnly: "View-only role cannot generate videos",
  teamAccessRevoked: "Team access changed",
  teamSubscriptionRequired: "Team owner must renew",
  photoAlt: "Photo {index}",
  playerEmpty: "No video yet",
  watch: "Watch",
  videoUnavailable: "Video unavailable",
  statusQueued: "Queued",
  statusRendering: "Rendering",
  statusReady: "Ready",
  statusFailed: "Failed",
};

describe("VideoPanel sample-listing guard", () => {
  it("does not expose the create-video flow when generation is disabled", () => {
    const GuardedVideoPanel = VideoPanel as unknown as (
      props: Parameters<typeof VideoPanel>[0] & { generationDisabled: boolean },
    ) => ReturnType<typeof VideoPanel>;

    render(
      <GuardedVideoPanel
        listingId="sample-listing"
        hasPhotos
        videos={[]}
        labels={labels}
        generationDisabled
      />,
    );

    expect(
      screen.queryByRole("button", { name: labels.createVideo }),
    ).toBeNull();
    expect(screen.queryByText(labels.createVideo)).toBeNull();
    expect(screen.getByText(labels.playerEmpty)).toBeTruthy();
  });
});

describe("VideoPanel language defaults", () => {
  it("defaults generated video language from the app locale", async () => {
    navState.locale = "es-AR";
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/photos")) {
          return Response.json({ photos: [] });
        }
        if (url.endsWith("/preview")) {
          return Response.json({
            thumbnails: [],
            overlayUrl: null,
            closingCardVariants: [],
            profileDefaultTemplate: "minimal-dark",
            voiceoverScript: null,
          });
        }
        if (url.endsWith("/video") && init?.method === "POST") {
          return Response.json({ id: "video-1" });
        }
        return Response.json({}, { status: 404 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <VideoPanel
        listingId="listing-1"
        hasPhotos
        videos={[]}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: labels.createVideo }));
    fireEvent.click(
      screen.getByRole("button", {
        name: `${labels.generate} · $0`,
      }),
    );

    await waitFor(() => {
      expect(navState.push).toHaveBeenCalledWith("/es-AR/app/videos/video-1");
    });

    const videoPost = fetchMock.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith("/video") && init?.method === "POST",
    );
    expect(JSON.parse(String(videoPost?.[1]?.body))).toMatchObject({
      language: "es",
    });
  });
});

describe("VideoPanel modal polish", () => {
  it("surfaces a translated generic error when the generate request fails at the network layer", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/photos")) {
          return Response.json({ photos: [] });
        }
        if (url.endsWith("/preview")) {
          return Response.json({
            thumbnails: [],
            overlayUrl: null,
            closingCardVariants: [],
            profileDefaultTemplate: "minimal-dark",
            voiceoverScript: null,
          });
        }
        if (url.endsWith("/video") && init?.method === "POST") {
          throw new Error("network down");
        }
        return Response.json({}, { status: 404 });
      },
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <VideoPanel
        listingId="listing-1"
        hasPhotos
        videos={[]}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: labels.createVideo }));
    fireEvent.click(
      screen.getByRole("button", {
        name: `${labels.generate} · $0`,
      }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(labels.errGeneric);
    expect(navState.push).not.toHaveBeenCalled();
  });

  it("gives selectable photo buttons localized accessible names", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/photos")) {
        return Response.json({
          photos: [
            { id: "hidden", url: "https://img.test/0.jpg", touchedUrl: null, isPublic: false },
            { id: "p1", url: "https://img.test/1.jpg", touchedUrl: null, isPublic: true },
            { id: "p2", url: "https://img.test/2.jpg", touchedUrl: null, isPublic: true },
          ],
        });
      }
      if (url.endsWith("/preview")) {
        return Response.json({
          thumbnails: [],
          overlayUrl: null,
          closingCardVariants: [],
          profileDefaultTemplate: "minimal-dark",
          voiceoverScript: null,
        });
      }
      return Response.json({}, { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <VideoPanel
        listingId="listing-1"
        hasPhotos
        videos={[]}
        labels={labels}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: labels.createVideo }));

    expect(
      (await screen.findByRole("button", { name: "Photo 1" })).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Photo 2" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Photo 3" })).toBeNull();
  });
});
