"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { X } from "@phosphor-icons/react";
import { Select } from "@/components/select";
import { StatusBadge, type StatusTone } from "@/app/[locale]/_components/status-badge";
import { APP_EYEBROW } from "@/components/app-chrome";
import { useInstanceConfig } from "@/components/instance-provider";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface VideoPanelProps {
  listingId: string;
  hasPhotos: boolean;
  creditBalance: number;
  videos: { id: string; status: string }[];
  generationDisabled?: boolean;
  /**
   * True when the signed-in team member is a read-only viewer. Pre-disables the
   * Generate control and swaps the hint to viewerReadOnly copy — the server
   * still enforces this (403 viewer_read_only), the prop is a UX affordance.
   */
  isViewer?: boolean;
  labels: {
    panelTitle: string;
    panelSubtitle: string;
    selectPhotosLabel: string;
    // Hint with a `__COUNT__` sentinel the client replaces with the live count.
    selectPhotosHint: string;
    createVideo: string;
    generate: string;
    generating: string;
    creditCost: string;
    creditsRemaining: string;
    estimatedTime: string;
    vibeLabel: string;
    vibeCinematic: string;
    vibeWarm: string;
    vibeModern: string;
    voiceoverLabel: string;
    voiceoverOn: string;
    voiceoverOff: string;
    musicLabel: string;
    musicNone: string;
    musicUpbeat: string;
    musicElegant: string;
    musicModern: string;
    musicCalm: string;
    previewTitle: string;
    voiceoverScript: string;
    closingCardPreview: string;
    profileNudge: string;
    errNoPhotos: string;
    errInsufficient: string;
    errGeneric: string;
    // Cap message with a `__CAP__` sentinel the client replaces with the live
    // per-member monthly cap returned on the 402 cap_reached response.
    errCap: string;
    // Shown when the server rejects the generate with `viewer_read_only` (a
    // read-only team member hit the 403). Also pre-disables the Generate button.
    viewerReadOnly: string;
    teamAccessRevoked: string;
    teamSubscriptionRequired: string;
    upgradeCredits?: string;
    loading?: string;
    photoAlt?: string;
    overlayAlt?: string;
    voiceoverToggle?: string;
    languageLabel?: string;
    statusQueued: string;
    statusRendering: string;
    statusReady: string;
    statusFailed: string;
    close?: string;
    playerEmpty: string;
    watch: string;
    videoUnavailable: string;
    localSlideshowBadge?: string;
  };
}

type Vibe = "cinematic" | "warm" | "modern";
type MusicTrackId = null | "upbeat-01" | "elegant-01" | "modern-01" | "calm-01";

type Lang = "en" | "es" | "pt";
type ClosingTemplate = "minimal-dark" | "gradient" | "editorial" | "bold";

interface PreviewData {
  thumbnails: string[];
  overlayUrl: string | null;
  closingCardVariants: { template: ClosingTemplate; url: string }[];
  profileDefaultTemplate: ClosingTemplate;
  voiceoverScript: string | null;
}

interface SelectablePhoto {
  id: string;
  url: string | null;
  touchedUrl: string | null;
}

// Mirror of the pipeline's CLIPS_PER_VIDEO — one clip per photo, capped at 5.
const CLIP_CAP = 5;

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const VIBES: Vibe[] = ["cinematic", "warm", "modern"];

const MUSIC_OPTIONS: {
  id: MusicTrackId;
  labelKey: keyof VideoPanelProps["labels"];
}[] = [
  { id: null, labelKey: "musicNone" },
  { id: "upbeat-01", labelKey: "musicUpbeat" },
  { id: "elegant-01", labelKey: "musicElegant" },
  { id: "modern-01", labelKey: "musicModern" },
  { id: "calm-01", labelKey: "musicCalm" },
];

function defaultMusicForVibe(vibe: Vibe): MusicTrackId {
  switch (vibe) {
    case "cinematic":
      return "elegant-01";
    case "warm":
      return "calm-01";
    case "modern":
      return "upbeat-01";
  }
}

function vibeLabel(vibe: Vibe, labels: VideoPanelProps["labels"]): string {
  switch (vibe) {
    case "cinematic":
      return labels.vibeCinematic;
    case "warm":
      return labels.vibeWarm;
    case "modern":
      return labels.vibeModern;
  }
}

function defaultLanguageForLocale(locale: string | undefined): Lang {
  if (locale?.startsWith("es")) return "es";
  if (locale?.startsWith("pt")) return "pt";
  return "en";
}

/* ------------------------------------------------------------------ */
/*  Status Badge (existing video)                                      */
/* ------------------------------------------------------------------ */

type VideoPipelineStatus = "queued" | "processing" | "ready" | "failed";

function isVideoPipelineStatus(status: string): status is VideoPipelineStatus {
  return (
    status === "queued" ||
    status === "processing" ||
    status === "ready" ||
    status === "failed"
  );
}

function videoStatusPresentation(
  status: string,
  statusLabels: {
    queued: string;
    rendering: string;
    ready: string;
    failed: string;
  },
): { tone: StatusTone; label: string } {
  if (!isVideoPipelineStatus(status)) {
    return { tone: "progress", label: statusLabels.rendering };
  }
  switch (status) {
    case "ready":
      return { tone: "success", label: statusLabels.ready };
    case "failed":
      return { tone: "danger", label: statusLabels.failed };
    case "queued":
      return { tone: "accent", label: statusLabels.queued };
    case "processing":
      return { tone: "progress", label: statusLabels.rendering };
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

function VideoStatusLink({
  video,
  statusLabels,
}: {
  video: { id: string; status: string };
  statusLabels: {
    queued: string;
    rendering: string;
    ready: string;
    failed: string;
  };
}) {
  const { locale } = useParams<{ locale: string }>();
  const { tone, label } = videoStatusPresentation(video.status, statusLabels);
  return (
    <Link
      href={`/${locale}/app/videos/${video.id}`}
      className="transition hover:brightness-125"
    >
      <StatusBadge tone={tone} label={label} />
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/*  InlineVideoPlayer                                                  */
/* ------------------------------------------------------------------ */

function InlineVideoPlayer({
  videoId,
  unavailableLabel,
  watchLabel,
}: {
  videoId: string;
  unavailableLabel: string;
  watchLabel: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/videos/${videoId}`);
        if (res.ok) {
          const json = (await res.json()) as {
            masterDownloadUrl: string | null;
          };
          if (!cancelled) setUrl(json.masterDownloadUrl);
        }
      } catch {
        // Network error → fall through to the unavailable state (finally sets done).
      } finally {
        if (!cancelled) setDone(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  if (!done) {
    return (
      <div className="aspect-video w-full animate-pulse rounded-2xl bg-white/[0.03]" />
    );
  }
  if (!url) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-2xl border border-white/[0.06] bg-white/[0.02] px-4 text-center font-mono text-[11px] text-neutral-500">
        {unavailableLabel}
      </div>
    );
  }
  return (
    <video
      controls
      preload="metadata"
      src={url}
      aria-label={watchLabel}
      className="aspect-video w-full rounded-2xl border border-white/[0.06] bg-black"
    />
  );
}

/* ------------------------------------------------------------------ */
/*  VideoPanel                                                         */
/* ------------------------------------------------------------------ */

export function VideoPanel({
  listingId,
  hasPhotos,
  creditBalance,
  videos,
  generationDisabled = false,
  isViewer = false,
  labels,
}: VideoPanelProps) {
  const router = useRouter();
  const { locale } = useParams<{ locale: string }>();
  const instance = useInstanceConfig();
  const isLocalSlideshow = instance.capabilities.videoEngine === "slideshow";
  const [expanded, setExpanded] = useState(false);
  const [vibe, setVibe] = useState<Vibe>("cinematic");
  const [voiceover, setVoiceover] = useState(
    () => instance.capabilities.tts !== "none",
  );
  const [musicTrackId, setMusicTrackId] = useState<MusicTrackId>(
    defaultMusicForVibe("cinematic"),
  );
  const [language, setLanguage] = useState<Lang>(() =>
    defaultLanguageForLocale(locale),
  );
  const [template, setTemplate] = useState<ClosingTemplate>("minimal-dark");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [photos, setPhotos] = useState<SelectablePhoto[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [generating, startGenerate] = useTransition();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  /* ---------- Photo picker ------------------------------------- */

  async function loadPhotos() {
    try {
      const res = await fetch(`/api/listings/${listingId}/photos`);
      if (!res.ok) return;
      const data = (await res.json()) as { photos: SelectablePhoto[] };
      setPhotos(data.photos);
      // Default to the first few photos so the panel matches today's
      // behavior out of the box; the agent can re-pick.
      setSelectedIds(data.photos.slice(0, CLIP_CAP).map((p) => p.id));
    } catch {
      // Non-blocking: if the fetch fails the agent generates with all photos.
    }
  }

  function togglePhoto(id: string) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= CLIP_CAP) return prev; // cap reached — ignore
      return [...prev, id];
    });
  }

  /* ---------- Preview fetcher ------------------------------------ */

  async function loadPreview(v: Vibe, lang: Lang = language) {
    setPreviewLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/listings/${listingId}/video/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vibe: v, language: lang }),
      });
      if (!res.ok) throw new Error("preview_failed");
      const data = (await res.json()) as PreviewData;
      setPreview(data);
      if (data.profileDefaultTemplate && !preview)
        setTemplate(data.profileDefaultTemplate);
    } catch {
      // Non-blocking: preview is nice-to-have, not a gate
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  /* ---------- Expand handler ------------------------------------- */

  function handleExpand() {
    // Capture the trigger so focus can be restored to it when the modal closes.
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    setExpanded(true);
    setError(null);
    loadPreview(vibe);
    loadPhotos();
  }

  /* ---------- Vibe change ---------------------------------------- */

  function handleVibeChange(v: Vibe) {
    setVibe(v);
    setMusicTrackId(defaultMusicForVibe(v));
    loadPreview(v);
  }

  /* ---------- Generate handler ----------------------------------- */

  async function handleGenerate() {
    setError(null);

    if (isViewer) {
      setError(labels.viewerReadOnly);
      return;
    }
    if (!hasPhotos) {
      setError(labels.errNoPhotos);
      return;
    }
    if (!isLocalSlideshow && creditBalance < 1) {
      setError(labels.errInsufficient);
      return;
    }

    let res: Response;
    try {
      res = await fetch(`/api/listings/${listingId}/video`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vibe,
          voiceover,
          musicTrackId,
          language,
          closingCardTemplate: template,
          selectedPhotoIds: selectedIds,
        }),
      });
    } catch {
      setError(labels.errGeneric);
      return;
    }

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        cap?: number;
      };
      // Unknown codes fall back to the generic translated message — never
      // surface a raw English server string to es/pt agents.
      const message =
        body.error === "listing has no photos to feed the pipeline"
          ? labels.errNoPhotos
          : body.error === "insufficient_video_credits"
            ? labels.errInsufficient
            : body.error === "viewer_read_only"
              ? labels.viewerReadOnly
              : body.error === "team_access_revoked"
                ? labels.teamAccessRevoked
                : body.error === "team_subscription_required"
                  ? labels.teamSubscriptionRequired
                  : body.error === "cap_reached"
                    ? labels.errCap.replace("__CAP__", String(body.cap ?? ""))
                    : labels.errGeneric;
      setError(message);
      return;
    }

    const data = (await res.json()) as { id: string };
    router.push(`/${locale}/app/videos/${data.id}`);
  }

  /* ---------- Modal lifecycle ------------------------------------ */

  // Lock body scroll + Escape-to-close while modal is open, and manage focus:
  // move focus to the Close button on open, trap Tab within the dialog, and
  // restore focus to the trigger on collapse — mirrors the MoreSheet pattern so
  // keyboard users don't tab through to the listing page behind the overlay
  // (WCAG 2.4.3). Runs only when expanded === true so the page stays scrollable
  // by default.
  useEffect(() => {
    if (!expanded) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusables = (): HTMLElement[] =>
      dialogRef.current
        ? Array.from(
            dialogRef.current.querySelectorAll<HTMLElement>(
              'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
            ),
          )
        : [];
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExpanded(false);
        return;
      }
      if (e.key !== "Tab") return;
      const els = focusables();
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && !!dialogRef.current?.contains(active);
      if (e.shiftKey && (active === first || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener("keydown", onKey);
      restoreFocusRef.current?.focus?.();
    };
  }, [expanded]);

  /* ---------- Render --------------------------------------------- */

  // Trigger card — shows the latest video status badge and inline players for
  // all ready videos. When expanded, the modal renders on top via portal-style overlay.
  const readyVideos = videos.filter((v) => v.status === "ready");
  // `videos` arrives newest-first (page.tsx orders by createdAt desc); videos[0] is the latest.
  const latest = videos[0] ?? null;

  const triggerCard = (
    <div className="rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-6 md:p-7">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {labels.panelTitle}
          </h2>
          <p className="mt-1 text-[13.5px] text-neutral-400">
            {labels.panelSubtitle}
          </p>
        </div>
        {latest && (
          <VideoStatusLink
            video={latest}
            statusLabels={{
              queued: labels.statusQueued,
              rendering: labels.statusRendering,
              ready: labels.statusReady,
              failed: labels.statusFailed,
            }}
          />
        )}
      </div>

      {readyVideos.length > 0 ? (
        <div className="mt-5 space-y-4">
          {readyVideos.map((v) => (
            <InlineVideoPlayer
              key={v.id}
              videoId={v.id}
              unavailableLabel={labels.videoUnavailable}
              watchLabel={labels.watch}
            />
          ))}
        </div>
      ) : (
        <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-500">
          {labels.playerEmpty}
        </p>
      )}

      {!generationDisabled && (
        <button
          type="button"
          onClick={handleExpand}
          className="mt-5 inline-flex items-center gap-2 rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-4 py-2 font-mono text-[11px] uppercase tracking-[0.16em] text-sand-100 transition hover:bg-sand-300/[0.14] active:scale-[0.98]"
        >
          {labels.createVideo}
        </button>
      )}
    </div>
  );

  if (!expanded) return triggerCard;

  // Expanded state: render modal over the trigger card.
  return (
    <>
      {triggerCard}
      <div
        className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-6"
        onClick={() => setExpanded(false)}
        role="dialog"
        aria-modal="true"
        aria-labelledby="video-modal-title"
      >
        <div
          ref={dialogRef}
          onClick={(e) => e.stopPropagation()}
          className="relative max-h-[92vh] w-full max-w-[680px] overflow-y-auto rounded-t-[28px] border border-white/[0.06] bg-canvas p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] md:p-8 sm:rounded-[28px] sm:pb-6 md:pb-8"
        >
          <button
            ref={closeRef}
            type="button"
            onClick={() => setExpanded(false)}
            aria-label={labels.close ?? "Close"}
            className="absolute right-4 top-4 inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 text-neutral-300 transition hover:border-white/20 hover:text-neutral-100"
          >
            <X size={16} weight="bold" />
          </button>
          <h2
            id="video-modal-title"
            className={`${APP_EYEBROW} text-sand-200`}
          >
            {labels.panelTitle}
          </h2>
          <p className="mt-3 max-w-[60ch] text-[14px] leading-relaxed text-neutral-400">
            {labels.panelSubtitle}
          </p>

          {/* ---- Photo picker ---- */}
          {photos.length > 0 && (
            <div className="mt-6">
              <span className={`${APP_EYEBROW} text-sand-200`}>
                {labels.selectPhotosLabel}
              </span>
              <p className="mt-1 text-[12.5px] text-neutral-500">
                {labels.selectPhotosHint.replace(
                  "__COUNT__",
                  String(selectedIds.length),
                )}
              </p>
              <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4">
                {photos.map((p, i) => {
                  const order = selectedIds.indexOf(p.id);
                  const selected = order !== -1;
                  const src = p.touchedUrl ?? p.url ?? "";
                  const atCap = !selected && selectedIds.length >= CLIP_CAP;
                  const photoLabel =
                    labels.photoAlt?.replace("{index}", String(i + 1)) ??
                    `Photo ${i + 1}`;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => togglePhoto(p.id)}
                      aria-label={photoLabel}
                      aria-pressed={selected}
                      disabled={atCap}
                      className={`relative aspect-[4/3] overflow-hidden rounded-lg border transition active:scale-[0.98] ${
                        selected
                          ? "border-sand-200 ring-2 ring-sand-200/50"
                          : atCap
                            ? "border-white/[0.06] opacity-40"
                            : "border-white/[0.06] hover:border-white/20"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={src}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                      {selected && (
                        <span className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-sand-200 text-[11px] font-semibold text-neutral-950">
                          {order + 1}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* ---- Vibe selector ---- */}
          <div className="mt-6">
            <span className={`${APP_EYEBROW} text-sand-200`}>
              {labels.vibeLabel}
            </span>
            <div className="mt-2 flex gap-2">
              {VIBES.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => handleVibeChange(v)}
                  className={`rounded-xl border px-4 py-2.5 text-[13px] font-medium transition active:scale-[0.97] ${
                    vibe === v
                      ? "border-sand-200 bg-sand-200/[0.12] text-sand-100"
                      : "border-white/[0.06] bg-white/[0.015] text-neutral-400 hover:border-white/[0.12] hover:text-neutral-300"
                  }`}
                >
                  {vibeLabel(v, labels)}
                </button>
              ))}
            </div>
          </div>

          {/* ---- Voiceover toggle ---- */}
          <div className="mt-5">
            <span className={`${APP_EYEBROW} text-sand-200`}>
              {labels.voiceoverLabel}
            </span>
            <div className="mt-2 flex items-center gap-3">
              <button
                type="button"
                role="switch"
                aria-checked={voiceover}
                aria-label={labels.voiceoverToggle ?? "Toggle voiceover"}
                onClick={() => setVoiceover((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition ${
                  voiceover ? "bg-sand-200" : "bg-white/[0.12]"
                }`}
              >
                <span
                  className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-neutral-950 shadow transition ${
                    voiceover ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
              <span className="text-[13px] text-neutral-400">
                {voiceover ? labels.voiceoverOn : labels.voiceoverOff}
              </span>
            </div>
          </div>

          {/* ---- Music dropdown ---- */}
          <div className="mt-5">
            <span className={`${APP_EYEBROW} text-sand-200`}>
              {labels.musicLabel}
            </span>
            <Select
              wrapperClassName="mt-2 w-full max-w-[240px]"
              value={musicTrackId ?? ""}
              onChange={(e) =>
                setMusicTrackId((e.target.value || null) as MusicTrackId)
              }
              className="rounded-lg border border-white/[0.06] bg-white/[0.03] py-2 pl-3 pr-9 text-[13px] text-neutral-200 outline-none focus:border-sand-300/40"
            >
              {MUSIC_OPTIONS.map((opt) => (
                <option key={opt.labelKey} value={opt.id ?? ""}>
                  {labels[opt.labelKey]}
                </option>
              ))}
            </Select>
          </div>

          {/* ---- Language selector ---- */}
          <div className="mt-5">
            <span className={`${APP_EYEBROW} text-sand-200`}>
              {labels.languageLabel ?? "Voiceover language"}
            </span>
            <Select
              wrapperClassName="mt-2 w-full max-w-[240px]"
              value={language}
              onChange={(e) => {
                const next = e.target.value as Lang;
                setLanguage(next);
                loadPreview(vibe, next);
              }}
              className="rounded-lg border border-white/[0.06] bg-white/[0.03] py-2 pl-3 pr-9 text-[13px] text-neutral-200 outline-none focus:border-sand-300/40"
            >
              <option value="en">English</option>
              <option value="es">Español</option>
              <option value="pt">Português</option>
            </Select>
          </div>

          {/* ---- Preview section ---- */}
          {(previewLoading || preview) && (
            <div className="mt-6 border-t border-white/[0.06] pt-5">
              <span className={`${APP_EYEBROW} text-sand-200`}>
                {labels.previewTitle}
              </span>

              {previewLoading ? (
                <div className="mt-3 flex items-center gap-2 text-[13px] text-neutral-500">
                  <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-sand-300/40 border-t-sand-200" />
                  {labels.loading ?? "Loading…"}
                </div>
              ) : preview ? (
                <div className="mt-3 space-y-4">
                  {/* Thumbnails */}
                  {preview.thumbnails.length > 0 && (
                    <div className="flex gap-2 overflow-x-auto pb-2">
                      {preview.thumbnails.map((url, i) => (
                        // eslint-disable-next-line @next/next/no-img-element -- dynamic R2 URLs
                        <img
                          key={i}
                          src={url}
                          alt={
                            labels.photoAlt?.replace(
                              "{index}",
                              String(i + 1),
                            ) ?? `Photo ${i + 1}`
                          }
                          className="h-16 w-24 shrink-0 rounded-lg border border-white/[0.06] object-cover"
                        />
                      ))}
                    </div>
                  )}

                  {/* Overlay preview */}
                  {preview.overlayUrl && (
                    // eslint-disable-next-line @next/next/no-img-element -- dynamic R2 URL
                    <img
                      src={preview.overlayUrl}
                      alt={labels.overlayAlt ?? "Overlay preview"}
                      className="max-h-40 rounded-lg border border-white/[0.06]"
                    />
                  )}

                  {/* Closing card template picker */}
                  {preview.closingCardVariants.length > 0 && (
                    <div>
                      <span className={`${APP_EYEBROW} text-neutral-500`}>
                        {labels.closingCardPreview}
                      </span>
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                        {preview.closingCardVariants.map((variant) => (
                          <button
                            key={variant.template}
                            type="button"
                            onClick={() => setTemplate(variant.template)}
                            aria-label={`${labels.closingCardPreview}: ${variant.template}`}
                            aria-pressed={template === variant.template}
                            className={`overflow-hidden rounded-lg border transition active:scale-[0.98] ${
                              template === variant.template
                                ? "border-sand-200 ring-2 ring-sand-200/50"
                                : "border-white/[0.06] hover:border-white/20"
                            }`}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element -- dynamic R2 URL */}
                            <img
                              src={variant.url}
                              alt={variant.template}
                              className="h-20 w-full object-cover"
                            />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Voiceover script */}
                  {preview.voiceoverScript && (
                    <div>
                      <span className={`${APP_EYEBROW} text-neutral-500`}>
                        {labels.voiceoverScript}
                      </span>
                      <p className="mt-1 max-w-[60ch] text-[13px] leading-relaxed text-neutral-300">
                        {preview.voiceoverScript}
                      </p>
                    </div>
                  )}

                  {/* Profile nudge (if no closing card) */}
                  {preview.closingCardVariants.length === 0 && (
                    <p className="text-[12.5px] italic text-neutral-500">
                      {labels.profileNudge}
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          )}

          {/* ---- Generate button + engine badge ---- */}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={generating || isViewer || (!isLocalSlideshow && creditBalance < 1)}
              aria-busy={generating}
              onClick={() => startGenerate(handleGenerate)}
              className="inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-sand-200"
            >
              {generating
                ? labels.generating
                : isLocalSlideshow
                  ? `${labels.generate} · $0`
                  : `${labels.generate} · ${labels.creditCost}`}
            </button>
            {isLocalSlideshow ? (
              <span
                data-testid="video-local-slideshow-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.12em] text-emerald-200"
              >
                {labels.localSlideshowBadge ?? "$0 Local Slideshow · Ken-Burns"}
              </span>
            ) : (
              <span className="text-[12.5px] text-neutral-500">
                {labels.creditsRemaining}
              </span>
            )}
          </div>

          {/* Estimated time */}
          <p className="mt-2 text-[12px] text-neutral-500">
            {labels.estimatedTime}
          </p>

          {/* Error display */}
          {error && (
            <div className="mt-3">
              <p
                className="font-mono text-[11px] text-rose-300"
                role="alert"
                aria-live="polite"
              >
                {error}
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
