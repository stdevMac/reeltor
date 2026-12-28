import { notFound, redirect } from "next/navigation";
import { isUuid } from "@/lib/uuid";
import { Suspense } from "react";
import { eq, desc, asc, inArray } from "drizzle-orm";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { getInstanceConfig } from "@/lib/instance-config";
import {
  db,
  loadWhatsappPairing,
  videos,
  listingPhotos,
  conversations,
} from "@reeltor/db";
import { getListingAnalytics } from "@/lib/listing-events";
import { matchingBuyerLabel } from "@/lib/matching-buyer-label";
import { ensureUserCached as ensureUser } from "@/lib/ensure-user";
import {
  buildFirstTouchDraft,
  getAgentProfileByUserId,
  getListingForViewers,
  getListingPrivate,
  getStoredMatchesForListing,
  isFieldPublic,
  isPublicListingVisible,
  isPublishable,
  MARKET_CODES,
  pickFirstTouchLocale,
  PUBLIC_FIELDS,
  slugGivesAwayAddress,
  summarizeMatchReason,
  videoSlugGivesAwayAddress,
  type PublicFieldName,
} from "@reeltor/listings";
import { publicDownload } from "@reeltor/storage-notify/r2";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight } from "@phosphor-icons/react/dist/ssr";
import { ListingForm } from "../_form";
import {
  refreshMatchScoresAction,
  setFieldVisibilityAction,
  updateListingAction,
} from "../_actions";
import {
  deleteListingAction,
  renewPublicLinkAction,
  setAcceptsViewingsAction,
  togglePublishAction,
} from "./_actions";
import { MediaManager } from "./_components/media-manager";
import { generativeTouchupAvailable } from "@/lib/generative-touchup";
import { SUPPORTED_IMPORT_PORTALS_DISPLAY } from "@/lib/supported-portals";
import type { Photo } from "./_components/media-types";
import { SavedBanner } from "../../settings/_components/saved-banner";
import { listingLabel } from "@/lib/listing-label";
import { publicFacts } from "@/lib/public-facts";
import { publicListingTitle } from "@reeltor/listings/public-title";
import { feeLabels } from "@/lib/fee-labels";
import { saveErrors } from "../_save-errors";
import { ListingTabs, type ListingTab } from "./_components/listing-tabs";
import { ListingPostCta } from "./_components/listing-post-cta";
import { ListingWorkflowHint } from "./_components/listing-workflow-hint";
import { ListingAiReadiness } from "./_components/listing-ai-readiness";
import { ListingQualityGate } from "./_components/listing-quality-gate";
import { ResumenPanel } from "./_components/resumen-panel";
import { CopyLink } from "../../settings/_components/copy-link";
import { publicListingUrlAbsolute } from "@/lib/public-url";
import { VideoPanel } from "./_components/video-panel";
import { DeleteListingDialog } from "./_components/delete-listing-dialog";
import {
  MatchingPanel,
  type MatchingPanelLabels,
  type MatchingRow,
} from "./_components/matching-panel";
import { AnalyticsPanel } from "./_components/analytics-panel";
import { RentalRequirementsCard } from "./_components/rental-requirements-card";
import { formatPrice } from "@/lib/format-price";
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_EYEBROW,
  APP_PANEL,
} from "@/components/app-chrome";
import { loadSamplePreview } from "@/lib/sample-preview";
import { loadListingDetailData } from "@/lib/listing-detail-data";
import { getVisibleScope } from "@/lib/org-context";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: "nav" });
  if (!isUuid(id)) return { title: t("listings") };
  // Agents keep several listings open at once; its name is the only tab
  // title that tells them apart. Single-row PK lookup, so cheap to repeat.
  const user = await ensureUser();
  const listing = await getListingPrivate(user.id, id);
  return { title: (listing && listingLabel(listing)) ?? t("listings") };
}

export default async function EditListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ error?: string; tab?: string; saved?: string }>;
}) {
  const { locale, id } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);
  const tCommon = await getTranslations({ locale, namespace: "common" });
  const tListings = await getTranslations({ locale, namespace: "listings" });
  const tSettings = await getTranslations({ locale, namespace: "settings" });
  const tMatching = await getTranslations({ locale, namespace: "matching" });
  const tPhotos = await getTranslations({ locale, namespace: "photos" });
  const tVideo = await getTranslations({ locale, namespace: "video" });
  const tEditor = await getTranslations({ locale, namespace: "listingEditor" });
  const tTabs = await getTranslations({ locale, namespace: "listingTabs" });
  const tResumen = await getTranslations({ locale, namespace: "resumen" });
  const tListingsNew = await getTranslations({
    locale,
    namespace: "listingsNew",
  });
  const tInbox = await getTranslations({ locale, namespace: "inbox" });
  const instance = await getInstanceConfig().catch(() => null);
  const brand = instance?.productName || "Realtor";
  if (!isUuid(id)) notFound();
  const user = await ensureUser();
  const listing = await getListingPrivate(user.id, id);
  if (!listing) {
    // Lists and leads of the whole team link here. A teammate's listing opens
    // in its read-only page.
    const { scope, canSeeAll } = await getVisibleScope();
    if (canSeeAll && (await getListingForViewers(scope, id))) {
      redirect(`/${locale}/app/listings/company/${id}`);
    }
    notFound();
  }
  const matchingEnabled = true;
  // Read-only team members (role 'viewer') see the listing but cannot mutate or
  // spend the org pool. Pre-disable the media/video controls for them (the
  // server still enforces it). No-op for solo users and manager/agent members.
  const { org } = await getVisibleScope();
  const isViewer = org?.role === "viewer";
  const generativeEnabled = await generativeTouchupAvailable();

  const updateAction = updateListingAction.bind(null, locale, listing.id);
  const refreshMatches = refreshMatchScoresAction.bind(
    null,
    locale,
    listing.id,
  );
  const togglePublish = togglePublishAction.bind(null, locale, listing.id);
  const renewPublicLink = renewPublicLinkAction.bind(null, locale, listing.id);
  const toggleAcceptsViewings = setAcceptsViewingsAction.bind(
    null,
    locale,
    listing.id,
    !listing.acceptsViewings,
  );
  const deleteListing = deleteListingAction.bind(null, locale, listing.id);
  const detailData = await loadListingDetailData(listing.isSample, {
    // The projection owns verified/fallback sample media, so the sample branch
    // does not repeat photo presigns or load CRM, credits, WA, or analytics.
    sample: () => loadSamplePreview(user.id, locale),
    real: async () => {
      const [
        matches,
        profile,
        pairing,
        listingVideos,
        photoRows,
        listingAnalytics,
      ] = await Promise.all([
        getStoredMatchesForListing(user.id, listing.id, 5),
        getAgentProfileByUserId(user.id),
        loadWhatsappPairing(user.id),
        db
          .select({
            id: videos.id,
            status: videos.status,
            publicSlug: videos.publicSlug,
          })
          .from(videos)
          .where(eq(videos.listingId, listing.id))
          .orderBy(desc(videos.createdAt))
          .limit(20),
        db
          .select()
          .from(listingPhotos)
          .where(eq(listingPhotos.listingId, listing.id))
          .orderBy(asc(listingPhotos.orderIndex)),
        getListingAnalytics(listing.id, { sinceDays: 30 }),
      ]);
      return {
        matches,
        profile,
        pairing,
        listingVideos,
        photoRows,
        listingAnalytics,
      };
    },
  });
  const samplePreview =
    detailData.kind === "sample" ? detailData.preview : null;
  const realData = detailData.kind === "real" ? detailData.data : null;
  const matches = realData?.matches ?? [];
  const profile = realData?.profile ?? null;
  const listingVideos = realData?.listingVideos ?? [];
  const photoRows = realData?.photoRows ?? [];
  const listingAnalytics = realData?.listingAnalytics ?? {
    since: new Date(),
    counts: { view: 0, wa_click: 0, contact_open: 0 },
    daily: [],
  };
  const whatsappPaired = realData?.pairing.usable ?? false;

  const samplePhotos: Photo[] = (samplePreview?.photos ?? []).map((photo) => ({
    id: photo.id,
    r2Key: "",
    caption: photo.caption,
    isPublic: photo.isPublic,
    orderIndex: photo.orderIndex,
    touchedUpR2Key: null,
    url: photo.url,
    touchedUrl: null,
    roomTag: null,
    classificationStatus: "classified",
    classificationError: null,
    classifiedAt: null,
  }));
  const photoCount = samplePreview ? samplePhotos.length : photoRows.length;
  // Hidden photos are not on the public page, so they do not count for it.
  const canPublish = photoRows.some((photo) => photo.isPublic);
  const hasPage = isPublishable(listing.status);
  const ai = instance?.capabilities.ai === true;
  const publishHint =
    photoCount === 0
      ? tListings("unpublishedBannerAddPhotoHint")
      : tListings("unpublishedBannerPublicPhotoHint");
  const realPhotos: Photo[] = await Promise.all(
    photoRows.map(async (photo) => {
      const [url, touchedUrl] = await Promise.all([
        publicDownload(photo.r2Key, 3600).catch(() => null),
        photo.touchedUpR2Key
          ? publicDownload(photo.touchedUpR2Key, 3600).catch(() => null)
          : Promise.resolve(null),
      ]);
      return {
        id: photo.id,
        r2Key: photo.r2Key,
        caption: photo.caption,
        isPublic: photo.isPublic,
        orderIndex: photo.orderIndex,
        touchedUpR2Key: photo.touchedUpR2Key,
        url,
        touchedUrl,
        roomTag: photo.roomTag,
        classificationStatus:
          photo.classificationStatus as Photo["classificationStatus"],
        classificationError: photo.classificationError,
        classifiedAt: photo.classifiedAt?.toISOString() ?? null,
      };
    }),
  );
  const initialPhotos = samplePreview ? samplePhotos : realPhotos;
  const coverUrl = listing.isSample
    ? (initialPhotos[0]?.touchedUrl ??
      initialPhotos[0]?.url ??
      samplePreview?.coverUrl ??
      null)
    : (initialPhotos[0]?.touchedUrl ?? initialPhotos[0]?.url ?? null);
  const latestVideo = samplePreview
    ? { id: "sample-preview", status: "ready" }
    : (listingVideos[0] ?? null);
  // Collapse the DB video_status enum into 4 UI buckets: any in-flight state
  // (queued/processing) shows as 'rendering'.
  const videoStatus: "none" | "ready" | "rendering" | "failed" = !latestVideo
    ? "none"
    : latestVideo.status === "ready"
      ? "ready"
      : latestVideo.status === "failed"
        ? "failed"
        : "rendering";

  const listingHeadline = listing.isSample
    ? tListings("sampleTitle")
    : (listingLabel(listing) ?? listing.slug);
  const agentDisplayName =
    profile?.displayName ?? tListings("defaultAgentName");
  const agentLanguages = profile?.languages ?? [];

  const convoIds = matches
    .map((m) => m.lead.conversationId)
    .filter((id): id is string => !!id);
  const convoNames =
    convoIds.length > 0
      ? await db
          .select({ id: conversations.id, buyerName: conversations.buyerName })
          .from(conversations)
          .where(inArray(conversations.id, convoIds))
      : [];
  const convoNameMap = new Map(convoNames.map((c) => [c.id, c.buyerName]));

  const matchingRows: MatchingRow[] = matches.map((m) => {
    const nameFromConvo = m.lead.conversationId
      ? convoNameMap.get(m.lead.conversationId)
      : null;
    const buyerLabel = matchingBuyerLabel({
      buyerJid: m.lead.buyerJid,
      buyerName: nameFromConvo?.trim() || m.lead.preferences?.name || null,
      webFallback: tInbox("webBuyer"),
    });
    // The buyer's own language is extracted into preferences.languages by the
    // lead extractor; passing null here meant every draft ignored it and fell
    // back to the agent's first configured language.
    const buyerLocale = m.lead.preferences?.languages?.[0] ?? null;
    const draftLocale = pickFirstTouchLocale(agentLanguages, buyerLocale);
    return {
      leadId: m.lead.id,
      buyerJid: m.lead.buyerJid,
      buyerLabel,
      state: m.lead.state,
      score: m.score,
      conversationId: m.lead.conversationId,
      defaultDraft: buildFirstTouchDraft({
        agentDisplayName,
        // This text goes to a buyer, so it never carries the private address.
        listingHeadline: publicListingTitle(publicFacts(listing), draftLocale),
        reason: summarizeMatchReason(m.breakdown, draftLocale),
        agentLanguages,
        buyerLocale,
      }),
    };
  });

  const matchingLabels: MatchingPanelLabels = {
    qualified: tMatching("state.qualified"),
    soft: tMatching("state.soft"),
    score: tMatching("scoreLabel"),
    inboxCta: tMatching("inboxCta"),
    empty: tMatching("empty"),
    emptyHint: tMatching("emptyHint"),
    sendCta: tMatching("sendCta"),
    sendCtaDisabledTooltip: tMatching("sendCtaDisabledTooltip"),
    modalTitle: tMatching("modal.title"),
    modalSubtitle: tMatching("modal.subtitle", { buyer: "{buyer}" }),
    modalSendButton: tMatching("modal.send"),
    modalCancelButton: tMatching("modal.cancel"),
    modalSending: tMatching("modal.sending"),
    modalSent: tMatching("modal.sent"),
    modalError: tMatching("modal.error"),
    modalErrorNotPaired: tMatching("modal.errorNotPaired"),
    modalErrorUnauthorized: tMatching("modal.errorUnauthorized"),
    modalErrorInsufficientCredits: tMatching("modal.errorInsufficientCredits"),
    modalErrorCapReached: tMatching("modal.errorCapReached"),
    modalErrorPlanRequired: tMatching("modal.errorPlanRequired"),
    modalErrorTeamAccessRevoked: tMatching("modal.errorTeamAccessRevoked"),
    modalErrorTeamSubscriptionRequired: tMatching(
      "modal.errorTeamSubscriptionRequired",
    ),
    modalErrorOutsideWindow: tMatching("modal.errorOutsideWindow"),
    modalErrorAlreadyContacted: tMatching("modal.errorAlreadyContacted"),
    modalErrorUnsupportedPeer: tMatching("modal.errorUnsupportedPeer"),
    upgradeCta: tMatching("modal.upgradeCta"),
  };

  const priceLabel =
    listing.priceCents != null
      ? formatPrice(listing.priceCents, listing.currency, locale)
      : null;

  const photoLabels = {
    title: tPhotos("title"),
    empty: tPhotos("empty"),
    upload: tPhotos("upload"),
    uploading: tPhotos("uploading"),
    delete: tPhotos("delete"),
    deleteAria: tPhotos("deleteAria"),
    deleteConfirm: tPhotos("deleteConfirm"),
    confirmAction: tCommon("confirm"),
    cancel: tCommon("cancel"),
    makePublic: tPhotos("makePublic"),
    makePrivate: tPhotos("makePrivate"),
    touchupErr: tPhotos("touchupErr"),
    touchupErrCredits: tPhotos("touchupErrCredits"),
    touchupErrPlan: tPhotos("touchupErrPlan"),
    touchupErrRateLimited: tPhotos("touchupErrRateLimited"),
    touchupErrCap: tPhotos("touchupErrCap", { cap: "__CAP__" }),
    touchupPending: tPhotos("touchupPending"),
    touchupGetCredits: tPhotos("touchupGetCredits"),
    aiBadge: tPhotos("aiBadge"),
    presets: {
      declutter: tPhotos("preset.declutter"),
      sky_replace: tPhotos("preset.sky_replace"),
      virtual_stage: tPhotos("preset.virtual_stage"),
      blemish_removal: tPhotos("preset.blemish_removal"),
    },
    // Sentinel-based templates: MediaManager runs on the client,
    // so we cannot pass () => translate functions across the
    // server→client boundary (Next 15 forbids function props).
    // Resolve here with placeholders and let the client swap in
    // the runtime values via String.replace.
    unsupportedTypeTemplate: tPhotos("unsupportedType", { name: "__NAME__" }),
    fileTooLargeTemplate: tPhotos("fileTooLarge", {
      name: "__NAME__",
      limit: 20,
    }),
    tooManyAtOnce: tPhotos("tooManyAtOnce", { limit: 20 }),
    uploadUrlFailed: tPhotos("uploadUrlFailed"),
    r2UploadFailedTemplate: tPhotos("r2UploadFailed", {
      status: "__STATUS__",
    }),
    registerFailed: tPhotos("registerFailed"),
    loadError: tPhotos("loadError"),
    retry: tCommon("retry"),
    roomTagLabels: {
      general: tListings("roomTag.general"),
      kitchen: tListings("roomTag.kitchen"),
      bathroom: tListings("roomTag.bathroom"),
      bedroom: tListings("roomTag.bedroom"),
      living: tListings("roomTag.living"),
      dining: tListings("roomTag.dining"),
      balcony: tListings("roomTag.balcony"),
      hallway: tListings("roomTag.hallway"),
      exterior: tListings("roomTag.exterior"),
      pool: tListings("roomTag.pool"),
      garage: tListings("roomTag.garage"),
      laundry: tListings("roomTag.laundry"),
      closet: tListings("roomTag.closet"),
      office: tListings("roomTag.office"),
    },
    roomTagSelect: tPhotos("roomTagSelect"),
    classify: tPhotos("classify"),
    classifying: tPhotos("classifying"),
    classificationPending: tPhotos("classificationPending"),
    classificationNeedsModel: tPhotos("classificationNeedsModel"),
    classificationFailed: tPhotos("classificationFailed"),
    classificationErrorRetryable: tPhotos("classificationErrorRetryable"),
    classificationErrorReview: tPhotos("classificationErrorReview"),
    classificationRetryHint: tPhotos("classificationRetryHint"),
    classificationReviewHint: tPhotos("classificationReviewHint"),
    reorderHint: tPhotos("reorderHint"),
    reorderError: tPhotos("reorderError"),
    enlarge: tPhotos("enlarge"),
    closeViewer: tPhotos("closeViewer"),
    prevPhoto: tPhotos("prevPhoto"),
    nextPhoto: tPhotos("nextPhoto"),
    // New keys the MediaManager / media subcomponents need.
    categoryAll: tPhotos("categoryAll"),
    setCover: tPhotos("setCover"),
    cover: tPhotos("cover"),
    aiImprovements: tPhotos("aiImprovements"),
    autoEnhanceLabel: tPhotos("autoEnhanceLabel"),
    autoEnhanceBadge: tPhotos("autoEnhanceBadge"),
    generativeTooltip: tPhotos("generativeTooltip"),
    generativeRequiresModelPrefix: tPhotos("generativeRequiresModelPrefix"),
    openIntegrationsLink: tPhotos("openIntegrationsLink"),
    before: tPhotos("before"),
    after: tPhotos("after"),
    revertTouchup: tPhotos("revertTouchup"),
    revertTouchupConfirm: tPhotos("revertTouchupConfirm"),
    revertError: tPhotos("revertError"),
    emptyEditor: tPhotos("emptyEditor"),
    tagError: tPhotos("tagError"),
    visibilityError: tPhotos("visibilityError"),
    deleteError: tPhotos("deleteError"),
    viewerReadOnly: tPhotos("viewerReadOnly"),
    teamAccessRevoked: tPhotos("teamAccessRevoked"),
    teamSubscriptionRequired: tPhotos("teamSubscriptionRequired"),
    classifyPartial: tPhotos("classifyPartial", { count: "__COUNT__" }),
    classifyCapReached: tPhotos("classifyCapReached"),
    downloadFlyer: tTabs("downloadFlyer"),
    downloadFlyerBusy: tTabs("downloadFlyerBusy"),
    downloadFlyerError: tTabs("downloadFlyerError"),
    importFromUrl: tPhotos("importFromUrl"),
    importFromUrlHint: tPhotos("importFromUrlHint"),
    portalImport: {
      importing: tPhotos("portalImport.importing"),
      failed: tPhotos("portalImport.failed"),
      noPhotos: tPhotos("portalImport.noPhotos"),
      timeout: tPhotos("portalImport.timeout"),
    },
    portalPaste: {
      title: tPhotos("importFromUrl"),
      description: tPhotos("importFromUrlHint"),
      placeholder: tListings("import.placeholder"),
      submit: tListings("import.submit"),
      submitting: tListings("import.submitting"),
      errors: {
        unsupportedSource: tListings("import.error.unsupportedSource", {
          portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
        }),
        network: tListings("import.error.network"),
        failed: tListings("import.error.failed"),
        empty: tListings("import.error.empty"),
        limitExceeded: tListings("import.error.limitExceeded"),
        upgradeCta: tListings("import.error.upgradeCta"),
        viewerReadOnly: tListings("import.error.viewerReadOnly"),
      },
    },
  };

  const videoLabels = {
    panelTitle: tVideo("panelTitle"),
    panelSubtitle: tVideo("panelSubtitle"),
    selectPhotosLabel: tVideo("selectPhotosLabel"),
    selectPhotosHint: tVideo("selectPhotosHint", { count: "__COUNT__" }),
    createVideo: tVideo("createVideo"),
    generate: tVideo("generate"),
    generating: tVideo("generating"),
    estimatedTime: tVideo("estimatedTime"),
    upgradeCredits: tVideo("upgradeCredits"),
    vibeLabel: tVideo("vibeLabel"),
    vibeCinematic: tVideo("vibeCinematic"),
    vibeWarm: tVideo("vibeWarm"),
    vibeModern: tVideo("vibeModern"),
    voiceoverLabel: tVideo("voiceoverLabel"),
    voiceoverOn: tVideo("voiceoverOn"),
    voiceoverOff: tVideo("voiceoverOff"),
    musicLabel: tVideo("musicLabel"),
    musicNone: tVideo("musicNone"),
    musicUpbeat: tVideo("musicUpbeat"),
    musicElegant: tVideo("musicElegant"),
    musicModern: tVideo("musicModern"),
    musicCalm: tVideo("musicCalm"),
    previewTitle: tVideo("previewTitle"),
    voiceoverScript: tVideo("voiceoverScript"),
    closingCardPreview: tVideo("closingCardPreview"),
    profileNudge: tVideo("profileNudge"),
    errNoPhotos: tVideo("errNoPhotos"),
    errNoPublicPhotos: tVideo("errNoPublicPhotos"),
    errInProgress: tVideo("errInProgress"),
    errInsufficient: tVideo("errInsufficient"),
    errGeneric: tVideo("errGeneric"),
    errCap: tVideo("errCap", { cap: "__CAP__" }),
    viewerReadOnly: tVideo("viewerReadOnly"),
    teamAccessRevoked: tVideo("teamAccessRevoked"),
    teamSubscriptionRequired: tVideo("teamSubscriptionRequired"),
    loading: tVideo("loading"),
    photoAlt: tVideo("photoAlt", { index: "{index}" }),
    overlayAlt: tVideo("overlayAlt"),
    voiceoverToggle: tVideo("voiceoverToggle"),
    statusQueued: tVideo("statusQueued"),
    statusRendering: tVideo("statusRendering"),
    statusReady: tVideo("statusReady"),
    statusFailed: tVideo("statusFailed"),
    close: tVideo("close"),
    // New keys for inline playback.
    playerEmpty: tVideo("playerEmpty"),
    watch: tVideo("watch"),
    videoUnavailable: tVideo("videoUnavailable"),
    languageLabel: tVideo("languageLabel"),
    localSlideshowBadge: tVideo("localSlideshowBadge"),
  };

  const formLabels = {
    title: tListings("field.title"),
    titleHint: tListings("titleHint"),
    status: tListings("statusLabel"),
    fields: {
      addressFull: tListings("field.addressFull"),
      addressPublicPart: tListings("field.addressPublicPart"),
      priceCents: tListings("field.priceCents"),
      monthlyRent: tListings("field.monthlyRent"),
      monthlyRentHint: tListings("field.monthlyRentHint"),
      currency: tListings("field.currency"),
      market: tListings("field.market"),
      beds: tListings("field.beds"),
      baths: tListings("field.baths"),
      m2: tListings("field.m2"),
      m2Covered: tListings("field.m2Covered"),
      propertyType: tListings("field.propertyType"),
      neighborhood: tListings("field.neighborhood"),
      parkingSpots: tListings("field.parkingSpots"),
      floor: tListings("field.floor"),
      age: tListings("field.age"),
      orientation: tListings("field.orientation"),
      disposition: tListings("field.disposition"),
      operationType: tListings("operationType.label"),
      descriptionLong: tListings("field.descriptionLong"),
      notes: tListings("field.notes"),
    },
    fees: feeLabels(tListings),
    errors: saveErrors(tListingsNew),
    perMonth: tListings("perMonth"),
    perYear: tListings("perYear"),
    // L2: build the dict over ALL markets so the form never falls back to a
    // raw code. (Labels exist for every code in `listings.marketOptions.*`.)
    marketOptions: Object.fromEntries(
      MARKET_CODES.map((m) => [m, tListings(`marketOptions.${m}`)]),
    ),
    coordsHint: tListings("coordsHint"),
    locationPicker: {
      coords: tListings("locationPicker.coords"),
      lat: tListings("locationPicker.lat"),
      lng: tListings("locationPicker.lng"),
      locate: tListings("locationPicker.locate"),
      locating: tListings("locationPicker.locating"),
      mapHint: tListings("locationPicker.mapHint"),
      clearPin: tListings("locationPicker.clearPin"),
      advanced: tListings("locationPicker.advanced"),
      notFound: tListings("locationPicker.notFound"),
      geoError: tListings("locationPicker.geoError"),
      noPin: tListings("locationPicker.noPin"),
    },
    placeholders: {
      title: tListings("placeholder.title"),
      addressFull: tListings("placeholder.addressFull"),
      addressPublicPart: tListings("placeholder.addressPublicPart"),
      priceCents: tListings("placeholder.priceCents"),
      beds: tListings("placeholder.beds"),
      baths: tListings("placeholder.baths"),
      m2: tListings("placeholder.m2"),
      neighborhood: tListings("placeholder.neighborhood"),
      floor: tListings("placeholder.floor"),
      age: tListings("placeholder.age"),
      orientation: tListings("placeholder.orientation"),
      disposition: tListings("placeholder.disposition"),
      descriptionLong: tListings("placeholder.descriptionLong"),
      notes: tListings("placeholder.notes"),
    },
    sections: {
      basics: tListings("section.basics"),
      details: tListings("section.details"),
      moreDetails: tListings("section.moreDetails"),
      amenities: tListings("section.amenities"),
      narrative: tListings("section.narrative"),
    },
    required: tListings("required"),
    publicPrivateHint: tListings("publicPrivateHint"),
    statusOptions: {
      draft: tListings("status.draft"),
      active: tListings("status.active"),
      pending: tListings("status.pending"),
      sold: tListings("status.sold"),
      rented: tListings("status.rented"),
      held: tListings("status.held"),
    },
    operationTypeOptions: {
      sale: tListings("operationType.sale"),
      rent: tListings("operationType.rent"),
      temporary: tListings("operationType.temporary"),
    },
    propertyTypeOptions: {
      apartment: tListings("propertyTypeOptions.apartment"),
      house: tListings("propertyTypeOptions.house"),
      ph: tListings("propertyTypeOptions.ph"),
      land: tListings("propertyTypeOptions.land"),
      office: tListings("propertyTypeOptions.office"),
      commercial: tListings("propertyTypeOptions.commercial"),
      warehouse: tListings("propertyTypeOptions.warehouse"),
    },
    amenityLabels: {
      pool: tListings("amenity.pool"),
      gym: tListings("amenity.gym"),
      balcony: tListings("amenity.balcony"),
      elevator: tListings("amenity.elevator"),
      laundry: tListings("amenity.laundry"),
      security: tListings("amenity.security"),
      storage: tListings("amenity.storage"),
      rooftop: tListings("amenity.rooftop"),
      terrace: tListings("amenity.terrace"),
      patio: tListings("amenity.patio"),
      bbq: tListings("amenity.bbq"),
      garden: tListings("amenity.garden"),
      ac: tListings("amenity.ac"),
      heating: tListings("amenity.heating"),
      furnished: tListings("amenity.furnished"),
    },
    amenityAddCustom: tListings("amenity.addCustom"),
    save: tCommon("save"),
    saving: tCommon("saving"),
    cancel: tCommon("cancel"),
  };

  const tabs: ListingTab[] = [
    {
      id: "overview",
      label: tTabs("resumen"),
      content: (
        <div className="space-y-4">
          {listing.isSample && (
            <SampleReadOnlyNotice
              locale={locale}
              body={tListings("sampleReadOnly")}
              action={tListings("sampleCreateAction")}
            />
          )}
          {!listing.isSample && (
            <ListingAiReadiness
              status={listing.status}
              detailsHref={`/${locale}/app/listings/${listing.id}?tab=details`}
              labels={{
                draftTitle: tResumen(ai ? "aiReady.draftTitle" : "aiReady.draftTitleNoAi"),
                draftBody: ai
                  ? tResumen("aiReady.draftBody", { brand })
                  : tResumen("aiReady.draftBodyNoAi"),
                draftCta: tResumen("aiReady.draftCta"),
                otherTitle: tResumen("aiReady.otherTitle"),
                otherBody: tResumen(ai ? "aiReady.otherBody" : "aiReady.otherBodyNoAi"),
                otherCta: tResumen("aiReady.otherCta"),
              }}
            />
          )}
          {!listing.isSample && (
            <ListingQualityGate
              priceCents={listing.priceCents}
              beds={listing.beds}
              propertyType={listing.propertyType}
              status={listing.status}
              detailsHref={`/${locale}/app/listings/${listing.id}?tab=details`}
              labels={{
                title: tResumen(ai ? "quality.title" : "quality.titleNoAi"),
                body: tResumen(ai ? "quality.body" : "quality.bodyNoAi"),
                missingPrice: tResumen("quality.missingPrice"),
                missingBeds: tResumen("quality.missingBeds"),
                cta: tResumen("quality.cta"),
              }}
            />
          )}
          {!listing.isSample && (
            <ListingWorkflowHint
              labels={{
                title: tResumen("workflowTitle"),
                done: tResumen("workflowStepDone"),
              }}
              steps={[
                {
                  href: `/${locale}/app/listings/${listing.id}?tab=details`,
                  label: tResumen("workflowStep1"),
                  done: listing.status === "active",
                },
                {
                  href: `/${locale}/app/listings/${listing.id}?tab=photos`,
                  label: tResumen("workflowStep2"),
                  done: photoCount > 0,
                },
                {
                  href: `/${locale}/app/listings/${listing.id}?tab=publishing`,
                  label: tResumen("workflowStep3"),
                  done: isPublicListingVisible(listing),
                },
              ]}
            />
          )}
          {!listing.isSample && (
            <div className="flex justify-end">
              <ListingPostCta
                locale={locale}
                listingId={listing.id}
                label={tListings("postCta")}
                disabled={photoCount === 0}
              />
            </div>
          )}
          <ResumenPanel
            coverUrl={coverUrl}
            headline={
              listingLabel(listing) ?? listing.slug
            }
            priceLabel={priceLabel}
            statusLabel={tListings(
              `status.${listing.status}` as "status.active",
            )}
            photoCount={photoCount}
            videoStatus={videoStatus}
            leadsCount={matchingRows.length}
            viewsCount={listingAnalytics.counts.view}
            hideStats={listing.isSample && photoCount === 0 && !latestVideo}
            labels={{
              statsTitle: tResumen("statsTitle"),
              photosLabel: tResumen("photosLabel"),
              videoLabel: tResumen("videoLabel"),
              leadsLabel: tResumen("leadsLabel"),
              viewsLabel: tResumen("viewsLabel"),
              noVideo: tResumen("noVideo"),
              videoReady: tResumen("videoReady"),
              videoRendering: tResumen("videoRendering"),
              videoFailed: tResumen("videoFailed"),
            }}
          />
        </div>
      ),
    },
    {
      id: "photos",
      label: tTabs("fotos"),
      content: listing.isSample ? (
        <div className="space-y-4">
          <SampleReadOnlyNotice
            locale={locale}
            body={tListings("sampleMediaBody")}
            action={tListings("sampleCreateAction")}
          />
          {initialPhotos.length > 0 ? (
            <MediaManager
              listingId={listing.id}
              labels={photoLabels}
              initialPhotos={initialPhotos}
              readOnly
            />
          ) : samplePreview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={samplePreview.coverUrl}
              alt={tListings("samplePhotoAlt")}
              className="aspect-[16/9] w-full max-w-[720px] rounded-2xl object-cover"
            />
          ) : null}
        </div>
      ) : (
        <MediaManager
          listingId={listing.id}
          labels={photoLabels}
          initialPhotos={initialPhotos}
          readOnly={listing.isSample || isViewer}
          generativeEnabled={generativeEnabled}
          locale={locale}
          listingHref={`/${locale}/app/listings/${listing.id}`}
        />
      ),
    },
    {
      id: "video",
      label: tTabs("video"),
      content: listing.isSample ? (
        <div className="space-y-4">
          <SampleReadOnlyNotice
            locale={locale}
            body={tListings("sampleVideoBody")}
            action={tListings("sampleCreateAction")}
          />
          {samplePreview ? (
            <video
              src={samplePreview.videoUrl}
              controls
              preload="metadata"
              poster={samplePreview.coverUrl}
              className="aspect-video w-full max-w-[820px] rounded-2xl bg-black"
            />
          ) : (
            listingVideos.length > 0 && (
              <VideoPanel
                listingId={listing.id}
                hasPhotos={photoCount > 0}
                videos={listingVideos}
                labels={videoLabels}
                generationDisabled
              />
            )
          )}
        </div>
      ) : (
        <VideoPanel
          listingId={listing.id}
          hasPhotos={photoCount > 0}
          videos={listingVideos}
          labels={videoLabels}
          generationDisabled={listing.isSample}
          isViewer={isViewer}
        />
      ),
    },
    {
      id: "details",
      label: tTabs("detalles"),
      content: listing.isSample ? (
        <SampleReadOnlyNotice
          locale={locale}
          body={tListings("sampleReadOnly")}
          action={tListings("sampleCreateAction")}
        />
      ) : (
        <ListingForm
          action={updateAction}
          mode="edit"
          initial={listing}
          cancelHref={`/${locale}/app/listings`}
          labels={formLabels}
          locale={locale}
          workspaceMarket={
            (profile?.market as
              | import("@reeltor/listings").MarketCode
              | null) ?? null
          }
        />
      ),
    },
    {
      id: "publishing",
      label: tTabs("publicacion"),
      content: listing.isSample ? (
        <SampleReadOnlyNotice
          locale={locale}
          body={tListings("sampleReadOnly")}
          action={tListings("sampleCreateAction")}
        />
      ) : (
        <div className="space-y-10">
          {/* publish/unpublish + view public + copy link (moved from the old header) */}
          <div className="flex flex-wrap items-center gap-3">
            <form action={togglePublish}>
              <button
                type="submit"
                // Publishing without a public photo is refused server-side.
                disabled={!listing.isPublished && !(canPublish && hasPage)}
                title={
                  !listing.isPublished && !canPublish && hasPage
                    ? publishHint
                    : undefined
                }
                className={
                  listing.isPublished ? APP_BTN_SECONDARY : APP_BTN_PRIMARY
                }
              >
                {listing.isPublished
                  ? tEditor("unpublish")
                  : tEditor("publish")}
              </button>
            </form>
            {isPublicListingVisible(listing) && listing.publicSlug && (
              <>
                <Link
                  href={`/${locale}/p/${listing.publicSlug}`}
                  target="_blank"
                  rel="noopener"
                  className={`${APP_BTN_SECONDARY} min-h-9 px-3 py-1.5 text-xs`}
                >
                  {tEditor("viewPublicPage")}
                  <ArrowUpRight size={13} aria-hidden="true" />
                </Link>
                <CopyLink
                  value={publicListingUrlAbsolute(listing.publicSlug, locale)}
                  copyLabel={tEditor("copyPublicLink")}
                  copiedLabel={tEditor("copied")}
                />
              </>
            )}
            {!hasPage && (
              <p className="basis-full text-sm text-neutral-400">
                {tListings("noPageForStatus")}
              </p>
            )}
          </div>
          {isPublicListingVisible(listing) &&
            listing.publicSlug &&
            (slugGivesAwayAddress(listing.publicSlug, listing) ||
              listingVideos.some(
                (v) =>
                  v.publicSlug &&
                  videoSlugGivesAwayAddress(v.publicSlug, listing),
              )) && (
              <div className={`${APP_PANEL} flex flex-wrap items-center gap-3`}>
                <p className="max-w-[60ch] flex-1 text-sm leading-relaxed text-neutral-400">
                  {tEditor("linkShowsAddress")}
                </p>
                <form action={renewPublicLink}>
                  <button
                    type="submit"
                    disabled={isViewer}
                    className={APP_BTN_SECONDARY}
                  >
                    {tEditor("newPublicLink")}
                  </button>
                </form>
              </div>
            )}
          {/* Autonomous viewing bookings. When on, buyers can request a
              viewing from the public page / in-chat AI within the agent's
              availability windows (configured at /app/availability). */}
          <div className={`${APP_PANEL} flex flex-wrap items-center gap-3`}>
            <div className="flex-1">
              <p className={`${APP_EYEBROW} text-sand-200`}>
                {tEditor("acceptsViewings")}
              </p>
              <p className="mt-1.5 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
                {tEditor("acceptsViewingsHint")}
              </p>
            </div>
            <form action={toggleAcceptsViewings}>
              <button
                type="submit"
                className={
                  listing.acceptsViewings ? APP_BTN_SECONDARY : APP_BTN_PRIMARY
                }
              >
                {listing.acceptsViewings
                  ? tEditor("disableViewings")
                  : tEditor("enableViewings")}
              </button>
            </form>
          </div>
          {/* Per-listing rental requisitos override (rent/temporary only) */}
          <RentalRequirementsCard
            locale={locale}
            listingId={listing.id}
            operationType={listing.operationType}
            listingReqs={listing.rentalRequirements ?? null}
            agentReqs={profile?.rentalRequirements ?? null}
            market={profile?.market ?? null}
            labels={{
              title: tEditor("rentalReqsTitle"),
              usingDefault: tEditor("usingDefaultReqs"),
              customizeLabel: tEditor("customizeReqs"),
              backToDefault: tEditor("backToDefaultReqs"),
              save: tCommon("save"),
              saving: tCommon("saving"),
              addTag: tSettings("field.areasServedAdd"),
              removeTag: tSettings("field.areasServedRemove"),
              months: tEditor("rentalMonths"),
              incomeMultiple: tEditor("rentalIncomeMultiple"),
              guarantees: tEditor("rentalGuarantees"),
              guaranteesExtra: tEditor("rentalGuaranteesExtra"),
              upfrontMonths: tEditor("rentalUpfrontMonths"),
              pets: tEditor("rentalPets"),
              petsYes: tEditor("rentalPetsYes"),
              petsNo: tEditor("rentalPetsNo"),
              petsUnset: tEditor("rentalPetsUnset"),
              otherConditions: tEditor("rentalOtherConditions"),
            }}
            guaranteeLabels={{
              garantia_propietaria: tEditor("guaranteeGarantiaPropietaria"),
              finaer: tEditor("guaranteeFinaer"),
              seguro_caucion: tEditor("guaranteeSeguroCaucion"),
              garante_personal: tEditor("guaranteeGarantePersonal"),
              fiador: tEditor("guaranteeFiador"),
              seguro_fianca: tEditor("guaranteeSeguroFianca"),
              caucao: tEditor("guaranteeCaucao"),
              titulo_capitalizacao: tEditor("guaranteeTituloCapitalizacao"),
              security_deposit: tEditor("guaranteeSecurityDeposit"),
              aval_bancario: tEditor("guaranteeAvalBancario"),
              nomina: tEditor("guaranteeNomina"),
              guarantor: tEditor("guaranteeGuarantor"),
              post_dated_cheques: tEditor("guaranteePostDatedCheques"),
              credit_check: tEditor("guaranteeCreditCheck"),
            }}
          />
          {/* field visibility list (moved from the aside) */}
          <div>
            <h2 className={`${APP_EYEBROW} text-sand-200`}>
              {`${tListings("visibility.public")} / ${tListings("visibility.private")}`}
            </h2>
            <p className="mt-3 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
              {tListings("visibilityHint")}
            </p>
            <ul className="mt-6 max-w-[480px] space-y-2">
              {PUBLIC_FIELDS.filter((f) => f !== "notes").map((field) => (
                <VisibilityRow
                  key={field}
                  listingId={listing.id}
                  locale={locale}
                  field={field}
                  label={tListings(`field.${field}` as "field.addressFull")}
                  isPublic={isFieldPublic(field, listing.fieldVisibility)}
                  labels={{
                    public: tListings("visibility.public"),
                    private: tListings("visibility.private"),
                  }}
                />
              ))}
            </ul>
          </div>
          {/* danger zone (moved from the bottom of the old main column) */}
          <div className="border-t border-rose-400/10 pt-8">
            <h2 className={`${APP_EYEBROW} text-rose-300/80`}>
              {tEditor("deleteListing")}
            </h2>
            <div className="mt-4">
              <DeleteListingDialog
                listingTitle={listingLabel(listing) ?? listing.slug}
                deleteAction={deleteListing}
                labels={{
                  trigger: tEditor("deleteListing"),
                  title: tEditor("deleteConfirmTitle"),
                  body: tEditor("deleteConfirmBody"),
                  confirm: tEditor("deleteConfirmButton"),
                  cancel: tEditor("deleteCancel"),
                  error: tEditor("deleteError"),
                }}
              />
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "leads",
      label: tTabs("leads"),
      content: (
        <div className="max-w-[640px]">
          <div className="flex items-center justify-between gap-3">
            <h2 className={`${APP_EYEBROW} text-sand-200`}>
              {tMatching("panelTitle")}
            </h2>
            {matchingEnabled && (
              <form action={refreshMatches}>
                <button
                  type="submit"
                  className="text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
                >
                  {tMatching("refresh")}
                </button>
              </form>
            )}
          </div>
          <p className="mt-3 max-w-[48ch] text-sm leading-relaxed text-neutral-400">
            {tMatching("panelSubtitle")}
          </p>
          {matchingEnabled ? (
            <>
              <MatchingPanel
                locale={locale}
                listingId={listing.id}
                rows={matchingRows}
                whatsappPaired={whatsappPaired}
                labels={matchingLabels}
              />
              {!whatsappPaired && matchingRows.length > 0 && (
                <a
                  href={`/${locale}/app/whatsapp`}
                  className="mt-3 inline-flex items-center gap-2 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
                >
                  {tMatching("connectWhatsappCta")}
                </a>
              )}
            </>
          ) : (
            <div className={`mt-5 ${APP_CARD} p-4`}>
              <p className="text-sm leading-relaxed text-neutral-300">
                {tMatching("modal.errorPlanRequired")}
              </p>
            </div>
          )}
        </div>
      ),
    },
    {
      id: "activity",
      label: tTabs("actividad"),
      content: (
        <div className="max-w-[640px]">
          <AnalyticsPanel
            listingId={listing.id}
            embedded
            locale={locale}
            timeZone={profile?.timezone}
            labels={{
              title: tListings("analyticsTitle"),
              subtitle: tListings("analyticsSubtitle"),
              views: tListings("analyticsViews"),
              waClicks: tListings("analyticsWaClicks"),
              contactOpens: tListings("analyticsContactOpens"),
              sparkTitle: tListings("analyticsSparkTitle"),
              empty: tListings("analyticsEmpty"),
            }}
          />
        </div>
      ),
    },
  ];

  return (
    <section>
      <Link
        href={`/${locale}/app/listings`}
        className="-my-2 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        {tListings("title")}
      </Link>
      <div className="mb-8 mt-5">
        <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-3xl">
          {listingHeadline}
        </h1>
        <div className="mt-1 font-mono text-xs text-neutral-400">
          {listing.slug}
        </div>
      </div>
      {sp.saved === "1" && (
        <SavedBanner className="mb-6 max-w-[720px]">{tListings("saved")}</SavedBanner>
      )}
      {/* UX-08: mutation on sample redirects here with ?error=sample_read_only */}
      {sp.error === "sample_read_only" && (
        <div
          role="alert"
          className="mb-6 max-w-[720px] rounded-2xl border border-sand-300/25 bg-sand-300/[0.06] px-4 py-3 text-sm leading-relaxed text-sand-100"
        >
          {tListings("sampleReadOnly")}
        </div>
      )}
      {/* B1: the active-listing cap kept this listing out of an active status
          (create race, or a draft→active flip with no slot left). */}
      {sp.error === "listing_limit_exceeded" && (
        <div
          role="alert"
          className="mb-6 max-w-[720px] rounded-2xl border surface-error px-4 py-3 text-sm leading-relaxed"
        >
          {tListingsNew("error.listing_limit_exceeded")}
        </div>
      )}
      {sp.error &&
        sp.error !== "sample_read_only" &&
        sp.error !== "listing_limit_exceeded" && (
          <div
            role="alert"
            className="mb-6 max-w-[720px] rounded-2xl border surface-error px-4 py-3 text-sm leading-relaxed"
          >
            {sp.error === "viewer_read_only"
              ? tListings("viewerReadOnly")
              : tListingsNew("error.generic")}
          </div>
        )}
      {!listing.isSample &&
        !listing.isPublished &&
        listing.status === "active" && (
          <div
            data-testid="unpublished-listing-banner"
            className="mb-6 flex max-w-[720px] flex-wrap items-center justify-between gap-4 rounded-2xl border border-sand-300/25 bg-sand-300/[0.06] px-5 py-4"
          >
            <div className="min-w-0">
              <p className="text-sm font-medium text-sand-100">
                {tListings("unpublishedBannerTitle")}
              </p>
              <p className="mt-1 max-w-[58ch] text-xs leading-relaxed text-neutral-300">
                {!canPublish
                  ? publishHint
                  : tListings(
                      instance?.capabilities.ai
                        ? "unpublishedBannerBody"
                        : "unpublishedBannerBodyNoAi",
                    )}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {!canPublish && (
                <Link
                  href={`/${locale}/app/listings/${listing.id}?tab=photos`}
                  className={APP_BTN_SECONDARY}
                >
                  {tListings("unpublishedBannerAddPhotoCta")}
                </Link>
              )}
              <form action={togglePublish}>
                <button
                  type="submit"
                  disabled={!canPublish}
                  className={APP_BTN_PRIMARY}
                >
                  {tListings("publishNow")}
                </button>
              </form>
            </div>
          </div>
        )}
      <Suspense
        fallback={
          <div aria-hidden="true">
            {/* Tab rail + content placeholder so the page doesn't flash a
                full-viewport blank while the tab payloads stream in. */}
            <div className="flex gap-6 border-b border-white/[0.06] pb-3">
              {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                <span
                  key={i}
                  className="h-4 w-16 rounded-full bg-white/[0.05]"
                />
              ))}
            </div>
            <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_360px]">
              <div className="aspect-[4/3] rounded-2xl border border-white/[0.04] bg-white/[0.02]" />
              <div className="rounded-2xl border border-white/[0.04] bg-white/[0.01] p-6">
                <div className="h-3 w-24 rounded-full bg-white/[0.05]" />
                <div className="mt-4 h-3 w-2/3 rounded-full bg-white/[0.04]" />
                <div className="mt-3 h-3 w-1/2 rounded-full bg-white/[0.04]" />
              </div>
            </div>
          </div>
        }
      >
        <ListingTabs
          tabs={listing.isSample ? tabs.slice(0, 3) : tabs}
          ariaLabel={tTabs("sectionsAria")}
        />
      </Suspense>
    </section>
  );
}

function SampleReadOnlyNotice({
  locale,
  body,
  action,
}: {
  locale: string;
  body: string;
  action: string;
  imageAlt?: string;
}) {
  return (
    <div className="max-w-[720px] overflow-hidden rounded-2xl border border-sand-300/20 bg-sand-300/[0.04]">
      <div className="flex flex-col items-start gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-[58ch] text-sm leading-relaxed text-neutral-300">
          {body}
        </p>
        <Link
          href={`/${locale}/app/listings/new`}
          className={`${APP_BTN_PRIMARY} shrink-0`}
        >
          {action}
        </Link>
      </div>
    </div>
  );
}

function VisibilityRow({
  listingId,
  locale,
  field,
  label,
  isPublic,
  labels,
}: {
  listingId: string;
  locale: string;
  field: PublicFieldName;
  label: string;
  isPublic: boolean;
  labels: { public: string; private: string };
}) {
  const next: "public" | "private" = isPublic ? "private" : "public";
  const toggle = setFieldVisibilityAction.bind(
    null,
    locale,
    listingId,
    field,
    next,
  );
  return (
    <li className="flex items-center justify-between gap-3 border-b border-white/[0.06] py-2.5">
      <span className="text-sm text-neutral-200">{label}</span>
      <form action={toggle}>
        <button
          type="submit"
          aria-label={`${label}: ${isPublic ? labels.public : labels.private}`}
          className={
            isPublic
              ? "rounded-md border border-sand-300/40 bg-sand-300/[0.08] px-2.5 py-1 text-xs font-medium text-sand-100 transition-colors duration-150 ease-out hover:bg-sand-300/[0.14]"
              : "rounded-md border border-white/[0.08] bg-surface-elevated px-2.5 py-1 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:text-neutral-200"
          }
        >
          {isPublic ? labels.public : labels.private}
        </button>
      </form>
    </li>
  );
}
