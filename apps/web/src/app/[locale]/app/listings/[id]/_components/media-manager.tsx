"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { DragEndEvent } from "@dnd-kit/core";
import { CircleNotch } from "@phosphor-icons/react";
import { attachPortalPhotos } from "./attach-portal-photos";
import { applyReorder, persistPhotoOrder } from "./photo-reorder";
import { filterByCategory } from "./media-categories";
import type { Photo } from "./media-types";
import { MediaHero } from "./media-hero";
import { MediaFilmstrip } from "./media-filmstrip";
import { MediaCategoryTabs } from "./media-category-tabs";
import { MediaEditorPanel, type EditorLabels } from "./media-editor-panel";
import { MediaLightbox } from "./media-lightbox";
import {
  PortalLinkPaste,
  type PortalLinkPasteLabels,
} from "@/components/listings/portal-link-paste";
import { APP_CARD, APP_EYEBROW } from "@/components/app-chrome";
import { PHOTO_ACCEPT, photoFileContentType } from "@/lib/upload-policy";

const MAX_FILE_MB = 20;
const MAX_FILES_PER_BATCH = 20;

/** fetch() that turns a dropped connection into a failed response, so every
 *  caller rolls back and shows its localized error instead of throwing. */
function fetchOrFail(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init).catch(() => new Response(null, { status: 503 }));
}

export interface MediaManagerLabels extends EditorLabels {
  title: string;
  empty: string;
  upload: string;
  uploading: string;
  importFromUrl: string;
  importFromUrlHint: string;
  portalImport: {
    importing: string;
    failed: string;
    noPhotos: string;
    timeout: string;
  };
  portalPaste: PortalLinkPasteLabels;
  classify: string;
  classifying: string;
  classificationPending: string;
  classificationNeedsModel: string;
  classificationFailed: string;
  classificationRetryHint: string;
  reorderHint: string;
  reorderError: string;
  tagError: string;
  /** Sentinel template — __COUNT__ replaced with the number of failed photos. */
  classifyPartial: string;
  classifyCapReached: string;
  downloadFlyer: string;
  downloadFlyerBusy: string;
  downloadFlyerError: string;
  enlarge: string;
  closeViewer: string;
  prevPhoto: string;
  nextPhoto: string;
  aiBadge: string;
  categoryAll: string;
  deleteConfirm: string;
  // Sentinel templates resolved client-side.
  fileTooLargeTemplate: string;
  unsupportedTypeTemplate: string;
  tooManyAtOnce: string;
  uploadUrlFailed: string;
  r2UploadFailedTemplate: string;
  registerFailed: string;
  loadError: string;
  retry: string;
  touchupErrCredits: string;
  touchupErrPlan: string;
  touchupErrRateLimited: string;
  // Cap message with a `__CAP__` sentinel replaced client-side with the live
  // per-member monthly cap from the 402 cap_reached response.
  touchupErrCap: string;
  touchupPending: string;
  touchupGetCredits: string;
  visibilityError: string;
  deleteError: string;
  // Shown when a mutating photo request returns `viewer_read_only` (403): a
  // read-only team member cannot change org photos.
  viewerReadOnly: string;
  teamAccessRevoked: string;
  teamSubscriptionRequired: string;
  revertError: string;
}

export function MediaManager({
  listingId,
  labels,
  initialPhotos,
  readOnly = false,
  billingHref,
  locale,
  listingHref,
  generativeEnabled,
}: {
  listingId: string;
  labels: MediaManagerLabels;
  initialPhotos?: Photo[];
  readOnly?: boolean;
  /** Localized billing path (e.g. `/es-AR/app/billing`) for the out-of-credits link. */
  billingHref?: string;
  /** Locale for the shared portal paste control. */
  locale?: string;
  /** Listing detail path used as the portal-paste return destination. */
  listingHref?: string;
  /** Whether this instance can run generative (non-Sharp) photo edits. */
  generativeEnabled?: boolean;
}) {
  const hasInitialPhotos = initialPhotos !== undefined;
  const [photos, setPhotos] = useState<Photo[]>(initialPhotos ?? []);
  const [loading, setLoading] = useState(!hasInitialPhotos);
  // Distinguish "load failed" from "no photos yet": both leave `photos`
  // empty, but only one should show the dashed empty state. A failed load
  // shows a retry affordance instead of a misleading "no photos" message.
  const [loadFailed, setLoadFailed] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const [flyerBusy, setFlyerBusy] = useState(false);
  const [portalPasteOpen, setPortalPasteOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // When true the error line also links to billing (out of credits / no plan).
  const [errBilling, setErrBilling] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const [activeId, setActiveId] = useState<string | null>(
    initialPhotos?.[0]?.id ?? null,
  );
  const [activeCategory, setActiveCategory] = useState("all");
  const [busyPreset, setBusyPreset] = useState<string | null>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [, startTransition] = useTransition();
  // The publish button above depends on which photos the listing has.
  const router = useRouter();

  function showError(text: string, opts?: { billing?: boolean }) {
    setErr(text);
    setErrBilling(opts?.billing ?? false);
  }

  /**
   * Read the machine error code off a failed photo-mutation response and return
   * the localized message, mapping the shared `viewer_read_only` (403) to its
   * dedicated copy. Returns the provided fallback for any other/unknown code so
   * we never surface a raw English server string.
   */
  async function messageForResponse(
    res: Response,
    fallback: string,
  ): Promise<string> {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    if (body.error === "viewer_read_only") return labels.viewerReadOnly;
    if (body.error === "team_access_revoked") return labels.teamAccessRevoked;
    if (body.error === "team_subscription_required") {
      setErrBilling(true);
      return labels.teamSubscriptionRequired;
    }
    return fallback;
  }
  function clearError() {
    setErr(null);
    setErrBilling(false);
  }

  const fetchPhotos = useCallback(
    async (showSkeleton: boolean) => {
      if (showSkeleton) setLoading(true);
      try {
        const res = await fetch(`/api/listings/${listingId}/photos`);
        if (res.ok) {
          const data = (await res.json()) as { photos: Photo[] };
          setPhotos(data.photos);
          setLoadFailed(false);
          // Keep an active selection so the hero is never empty when photos exist.
          setActiveId((cur) =>
            cur && data.photos.some((photo) => photo.id === cur)
              ? cur
              : (data.photos[0]?.id ?? null),
          );
        } else if (showSkeleton) {
          setLoadFailed(true);
        }
      } catch {
        if (showSkeleton) setLoadFailed(true);
      } finally {
        if (showSkeleton) setLoading(false);
      }
    },
    [listingId],
  );
  useEffect(() => {
    void fetchPhotos(!hasInitialPhotos);
  }, [fetchPhotos, hasInitialPhotos]);

  // Portal paste returns here as `?photoImportId=<id>`: wait for the worker, then
  // attach the gallery to this listing.
  const photoImportId = useSearchParams()?.get("photoImportId") ?? null;
  const [portalImporting, setPortalImporting] = useState(false);
  const portalImportLabels = labels.portalImport;
  const viewerReadOnlyLabel = labels.viewerReadOnly;
  useEffect(() => {
    if (!photoImportId || readOnly) return;
    let cancelled = false;
    void (async () => {
      setPortalImporting(true);
      setPortalPasteOpen(false);
      setErr(null);
      setErrBilling(false);
      const outcome = await attachPortalPhotos(listingId, photoImportId, {
        isCancelled: () => cancelled,
      });
      if (outcome === "cancelled" || cancelled) return;
      await fetchPhotos(false);
      if (cancelled) return;
      setPortalImporting(false);
      if (outcome === "no_photos") setErr(portalImportLabels.noPhotos);
      else if (outcome === "timeout") setErr(portalImportLabels.timeout);
      else if (outcome === "viewer_read_only") setErr(viewerReadOnlyLabel);
      else if (outcome === "failed") setErr(portalImportLabels.failed);
      // Drop the param so a reload does not attach the same gallery twice.
      const url = new URL(window.location.href);
      url.searchParams.delete("photoImportId");
      window.history.replaceState(null, "", url);
      router.refresh();
    })();
    return () => {
      cancelled = true;
    };
    // Labels are server-rendered strings; only a new import id restarts this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photoImportId, listingId, readOnly, fetchPhotos]);

  async function handleFiles(files: FileList | null) {
    if (readOnly) return;
    if (!files || files.length === 0) return;
    clearError();
    if (files.length > MAX_FILES_PER_BATCH) {
      showError(labels.tooManyAtOnce);
      return;
    }
    const arr = Array.from(files);
    const oversize = arr.find((f) => f.size > MAX_FILE_MB * 1024 * 1024);
    if (oversize) {
      showError(labels.fileTooLargeTemplate.replace("__NAME__", oversize.name));
      return;
    }
    const unsupported = arr.find((f) => !photoFileContentType(f));
    if (unsupported) {
      showError(
        labels.unsupportedTypeTemplate.replace("__NAME__", unsupported.name),
      );
      return;
    }
    setUploading(true);
    try {
      for (const file of arr) {
        const contentType = photoFileContentType(file)!;
        const presign = await fetchOrFail("/api/upload-url", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            filename: file.name,
            contentType,
            sizeBytes: file.size,
          }),
        });
        if (!presign.ok) {
          showError(await messageForResponse(presign, labels.uploadUrlFailed));
          break;
        }
        const { key, url, intentToken } = (await presign.json()) as {
          key: string;
          url: string;
          intentToken: string;
        };
        const put = await fetchOrFail(url, {
          method: "PUT",
          headers: { "content-type": contentType },
          body: file,
        });
        if (!put.ok) {
          showError(
            labels.r2UploadFailedTemplate.replace(
              "__STATUS__",
              String(put.status),
            ),
          );
          break;
        }
        const reg = await fetchOrFail(`/api/listings/${listingId}/photos`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ r2Key: key, intentToken }),
        });
        if (!reg.ok) {
          showError(await messageForResponse(reg, labels.registerFailed));
          break;
        }
      }
      await fetchPhotos(false);
      router.refresh();
    } finally {
      setUploading(false);
    }
  }

  function togglePublic(photo: Photo) {
    if (readOnly) return;
    clearError();
    setPhotos((prev) =>
      prev.map((p) =>
        p.id === photo.id ? { ...p, isPublic: !p.isPublic } : p,
      ),
    );
    startTransition(async () => {
      const res = await fetchOrFail(`/api/listings/${listingId}/photos/${photo.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isPublic: !photo.isPublic }),
      });
      if (!res.ok) {
        // Say WHY the optimistic flip is being undone before refetching.
        showError(await messageForResponse(res, labels.visibilityError));
        await fetchPhotos(false);
      } else {
        router.refresh();
      }
    });
  }

  function removePhoto(photoId: string) {
    if (readOnly) return;
    // Re-anchor the active selection BEFORE the optimistic removal so the hero
    // and editor don't blank out while other photos remain. Prefer the photo
    // that slides into the deleted slot, then the previous one, then the first.
    const idx = photos.findIndex((p) => p.id === photoId);
    const next = photos.filter((p) => p.id !== photoId);
    setPhotos(next); // optimistic
    if (activeId === photoId) {
      setActiveId(next[idx]?.id ?? next[idx - 1]?.id ?? next[0]?.id ?? null);
    }
    startTransition(async () => {
      const res = await fetchOrFail(`/api/listings/${listingId}/photos/${photoId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        showError(await messageForResponse(res, labels.deleteError));
        await fetchPhotos(false); // restore the optimistically removed photo
      } else {
        router.refresh();
      }
    });
  }

  async function revertTouchup(photo: Photo) {
    if (readOnly) return;
    clearError();
    setPhotos((prev) =>
      prev.map((p) =>
        p.id === photo.id ? { ...p, touchedUpR2Key: null, touchedUrl: null } : p,
      ),
    );
    const res = await fetchOrFail(`/api/listings/${listingId}/photos/${photo.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ touchedUpR2Key: null }),
    });
    if (!res.ok) showError(await messageForResponse(res, labels.revertError));
    await fetchPhotos(false);
  }

  async function touchup(photo: Photo, preset: string) {
    if (readOnly) return;
    clearError();
    setBusyPreset(preset);
    try {
      const res = await fetchOrFail(
        `/api/listings/${listingId}/photos/${photo.id}/touchup`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ preset }),
        },
      );
      if (res.status === 202) {
        // Concurrent duplicate: the same touch-up is already mid-flight.
        // 202 is inside res.ok, so without this branch it read as silent
        // success. Tell the user instead.
        showError(labels.touchupPending);
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
          cap?: number;
        };
        // Map machine codes to localized copy (mirrors video-panel.tsx's
        // handleGenerate mapping); unknown codes fall back to the generic
        // translated message, never a raw server string.
        if (body.error === "viewer_read_only") {
          showError(labels.viewerReadOnly);
        } else if (body.error === "insufficient_touchup_credits") {
          showError(labels.touchupErrCredits, { billing: true });
        } else if (body.error === "cap_reached") {
          // Manager-set per-member monthly cap. No billing link: topping up the
          // pool is the manager's job, not this member's.
          showError(
            labels.touchupErrCap.replace("__CAP__", String(body.cap ?? "")),
          );
        } else if (body.error === "subscription_required") {
          showError(labels.touchupErrPlan, { billing: true });
        } else if (body.error === "rate_limited") {
          showError(labels.touchupErrRateLimited);
        } else {
          showError(labels.touchupErr);
        }
        return;
      }
      await fetchPhotos(false);
    } finally {
      setBusyPreset(null);
    }
  }

  async function changeRoomTag(photo: Photo, tag: string) {
    if (readOnly) return;
    setPhotos((prev) =>
      prev.map((p) =>
        p.id === photo.id
          ? {
              ...p,
              roomTag: tag,
              classificationStatus: "classified",
              classificationError: null,
            }
          : p,
      ),
    );
    const res = await fetchOrFail(`/api/listings/${listingId}/photos/${photo.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roomTag: tag }),
    });
    if (!res.ok) showError(await messageForResponse(res, labels.tagError));
    await fetchPhotos(false);
  }

  async function downloadFlyer() {
    if (readOnly) return;
    setFlyerBusy(true);
    clearError();
    try {
      const res = await fetch(`/api/listings/${listingId}/flyer`, {
        method: "POST",
      });
      if (!res.ok) {
        showError(labels.downloadFlyerError);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `flyer-${listingId}.png`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showError(labels.downloadFlyerError);
    } finally {
      setFlyerBusy(false);
    }
  }

  async function classifyAll() {
    if (readOnly) return;
    setClassifying(true);
    clearError();
    try {
      const res = await fetchOrFail(`/api/listings/${listingId}/photos/classify`, {
        method: "POST",
      });
      if (!res.ok) {
        showError(labels.tagError);
      } else {
        const data = (await res.json().catch(() => null)) as {
          failed?: number;
          capped?: boolean;
        } | null;
        // Partial failure: some photos couldn't be classified (model timeout,
        // network). Say so — a silent partial run looks like the AI just
        // ignored half the gallery.
        if (data?.failed) {
          showError(
            labels.classifyPartial.replace("__COUNT__", String(data.failed)),
          );
        } else if (data?.capped) {
          showError(labels.classifyCapReached);
        }
      }
      await fetchPhotos(false);
    } finally {
      setClassifying(false);
    }
  }

  async function reorder(nextIds: string[], nextPhotos: Photo[]) {
    if (readOnly) return;
    let prev: Photo[] = [];
    setPhotos((current) => {
      prev = current; // capture the value actually being replaced
      return nextPhotos;
    });
    clearError();
    const ok = await persistPhotoOrder(listingId, nextIds);
    if (!ok) {
      setPhotos(prev); // revert
      showError(labels.reorderError);
    }
  }

  async function handleDragEnd(event: DragEndEvent) {
    if (readOnly) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const next = applyReorder(photos, String(active.id), String(over.id));
    await reorder(
      next.map((p) => p.id),
      next,
    );
  }

  async function setCover(photo: Photo) {
    if (readOnly) return;
    if (photos[0]?.id === photo.id) return;
    const next = applyReorder(photos, photo.id, photos[0]!.id);
    await reorder(
      next.map((p) => p.id),
      next,
    );
  }

  function selectCategory(tag: string) {
    setActiveCategory(tag);
    const first = filterByCategory(photos, tag)[0];
    if (first) setActiveId(first.id);
  }

  const coverId = photos[0]?.id ?? null;
  const visible = useMemo(
    () => filterByCategory(photos, activeCategory),
    [photos, activeCategory],
  );
  // The active photo must come from the full list (it may be filtered out of view).
  const activePhoto = photos.find((p) => p.id === activeId) ?? null;

  function openLightbox() {
    if (!activePhoto) return;
    const idx = photos.findIndex((p) => p.id === activePhoto.id);
    if (idx !== -1) setLightboxIndex(idx);
  }

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className={`${APP_EYEBROW} text-sand-200`}>
          {labels.title}
          {photos.length > 0 && (
            <span className="ml-2 tabular-nums text-neutral-400">{photos.length}</span>
          )}
        </h2>
        <div className="flex flex-wrap items-center gap-3">
          {!readOnly && photos.length > 0 && (
            <button
              type="button"
              disabled={classifying}
              onClick={() => void classifyAll()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 disabled:opacity-50"
            >
              {classifying && (
                <CircleNotch
                  size={12}
                  weight="bold"
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )}
              <span>{classifying ? labels.classifying : labels.classify}</span>
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              disabled={flyerBusy}
              onClick={() => void downloadFlyer()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 disabled:opacity-50"
            >
              {flyerBusy && (
                <CircleNotch
                  size={12}
                  weight="bold"
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )}
              <span>{flyerBusy ? labels.downloadFlyerBusy : labels.downloadFlyer}</span>
            </button>
          )}
          {!readOnly && locale && listingHref && (
            <button
              type="button"
              onClick={() => setPortalPasteOpen((v) => !v)}
              className="text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
            >
              {labels.importFromUrl}
            </button>
          )}
          {!readOnly && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100">
              {uploading && (
                <CircleNotch
                  size={12}
                  weight="bold"
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
              )}
              <span>{uploading ? labels.uploading : labels.upload}</span>
              <input
                ref={uploadInputRef}
                type="file"
                accept={PHOTO_ACCEPT}
                multiple
                className="sr-only"
                onChange={(e) => {
                  void handleFiles(e.target.files);
                  e.currentTarget.value = "";
                }}
                disabled={uploading}
              />
            </label>
          )}
        </div>
      </div>

      {portalPasteOpen && !readOnly && locale && listingHref && (
        <div className="mt-4">
          <PortalLinkPaste
            locale={locale}
            labels={labels.portalPaste}
            destinationHref={`${listingHref}?tab=photos&photoImportId={id}`}
          />
          <p className="mt-2 text-xs text-neutral-400">
            {labels.importFromUrlHint}
          </p>
        </div>
      )}

      {portalImporting && (
        <p
          role="status"
          className="mt-3 inline-flex items-center gap-1.5 text-xs text-neutral-300"
        >
          <CircleNotch
            size={12}
            weight="bold"
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none"
          />
          {labels.portalImport.importing}
        </p>
      )}

      {err && (
        <p role="alert" className="mt-3 text-xs text-rose-300">
          {err}
          {errBilling && billingHref && (
            <a
              href={billingHref}
              className="ml-2 font-medium text-sand-200 underline underline-offset-2 hover:text-sand-100"
            >
              {labels.touchupGetCredits}
            </a>
          )}
        </p>
      )}

      {loading ? (
        <div className="mt-6 h-72 animate-pulse rounded-2xl bg-surface-elevated motion-reduce:animate-none" />
      ) : loadFailed && photos.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-rose-300/20 px-5 py-10 text-center">
          <p className="text-sm text-rose-300">
            {labels.loadError}
          </p>
          <button
            type="button"
            onClick={() => void fetchPhotos(true)}
            className="mt-3 text-xs font-medium text-sand-200 underline decoration-white/20 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100"
          >
            {labels.retry}
          </button>
        </div>
      ) : photos.length === 0 ? (
        readOnly ? (
          <div className={`${APP_CARD} mt-6 border-dashed px-5 py-10 text-center text-sm text-neutral-400`}>
            {labels.empty}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            className="mt-6 block w-full rounded-2xl border border-dashed border-white/[0.12] bg-surface px-5 py-10 text-center text-sm text-neutral-400 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:text-sand-200"
          >
            {labels.empty}
          </button>
        )
      ) : (
        <>
          <div className="mt-5">
            <MediaCategoryTabs
              items={photos}
              active={activeCategory}
              allLabel={labels.categoryAll}
              tagLabels={labels.roomTagLabels}
              onSelect={selectCategory}
            />
          </div>
          <div
            className={`mt-5 grid grid-cols-1 gap-5 ${readOnly ? "" : "lg:grid-cols-[1.6fr_1fr]"}`}
          >
            <MediaHero
              photo={activePhoto}
              isCover={!!activePhoto && activePhoto.id === coverId}
              labels={{
                cover: labels.cover,
                enlarge: labels.enlarge,
                empty: labels.empty,
              }}
              onEnlarge={openLightbox}
            />
            {!readOnly && (
              <MediaEditorPanel
                photo={activePhoto}
                isCover={!!activePhoto && activePhoto.id === coverId}
                busyPreset={busyPreset}
                locale={locale}
                generativeEnabled={generativeEnabled}
                labels={labels}
                onRoomTag={changeRoomTag}
                onTouchup={touchup}
                onRevertTouchup={revertTouchup}
                onTogglePublic={togglePublic}
                onSetCover={setCover}
                onRemove={removePhoto}
              />
            )}
          </div>
          <div className="group mt-5">
            <MediaFilmstrip
              photos={visible}
              activeId={activeId}
              coverId={coverId}
              labels={{
                reorderHint: labels.reorderHint,
                cover: labels.cover,
                aiBadge: labels.aiBadge,
                prev: labels.prevPhoto,
                next: labels.nextPhoto,
              }}
              onSelect={setActiveId}
              onDragEnd={(e) => void handleDragEnd(e)}
              reorderEnabled={!readOnly}
            />
          </div>
        </>
      )}

      {lightboxIndex !== null && photos[lightboxIndex] && (
        <MediaLightbox
          photos={photos}
          index={lightboxIndex}
          closeLabel={labels.closeViewer}
          prevLabel={labels.prevPhoto}
          nextLabel={labels.nextPhoto}
          onClose={() => setLightboxIndex(null)}
          onNavigate={setLightboxIndex}
        />
      )}
    </div>
  );
}
