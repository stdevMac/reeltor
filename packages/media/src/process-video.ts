import { and, eq, isNull } from 'drizzle-orm';
import {
  db,
  jobSteps,
  users,
  videos,
  agentProfile,
  resolveBrandName,
  resolveBrandLogoKey,
  recordMediaAiDisclosure,
  loadWhatsappPairing,
} from '@reeltor/db';
import { mkdtemp, writeFile, unlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { ingestFromUpload } from './ingest/from-upload';
import { buildPrompt, generateClip } from './veo';
import {
  resolveVideoEngine,
  resolveVideoEngineNameAsync,
} from './video-engine';
import { generateVoiceover } from './voiceover';
import { renderOverlayPng } from './overlay';
import {
  renderBrandOverlayPng,
  PORTAL_BRANDING_SECONDS,
} from './brand-overlay';
import { renderClosingCardPng } from './closing-card';
import { getMusicTrack, beatsFromBpm, loadLocalMusicTrack } from './music';
import {
  assemble,
  blackFramePercent,
  probeClip,
  FFPROBE_PATH,
  FFMPEG_PATH,
} from './assemble';
import {
  evaluateClip,
  evaluateMaster,
  type MasterAspect,
} from './quality-gate';
import { getObjectBuffer, deleteObject } from '@reeltor/storage-notify/r2';
import { localeToLang, SUPPORTED_LANGUAGES } from './voiceover-i18n';
import type { Lang } from './voiceover-i18n';
import {
  isClosingTemplate,
  DEFAULT_CLOSING_TEMPLATE,
  type ClosingAspect,
} from './closing-templates';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { persistVideoOutputs } from './video-output-persistence';
import { renderWhatsAppCut } from './whatsapp-cut';
import { notifyVideoReady } from '@reeltor/storage-notify/notify';
import type { ListingMeta, Vibe, AgentCard } from './types';
import { sanitizeVideoError } from '@reeltor/storage-notify/sanitize-video-error';
// Clip count and re-roll budget are cost inputs, not render knobs. They live in
// video-cost.ts next to the dollar derivation so the margin math cannot drift.
import { CLIPS_PER_VIDEO, MAX_REROLLS_PER_VIDEO } from './video-cost';
import { env } from './env';

const execFileP = promisify(execFile);

/** Probe an audio file's duration in seconds (used for the music duck window).
 * Returns undefined on any failure (the audio mix falls back to a constant bed). */
async function probeAudioSeconds(path: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFileP(
      FFPROBE_PATH,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        path,
      ],
      { timeout: 30_000 },
    );
    const n = Number(stdout.trim());
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

type StepName =
  | 'ingest'
  | 'clips'
  | 'voiceover'
  | 'overlay'
  | 'closing'
  | 'assemble'
  | 'upload';

/**
 * Records one pipeline step to `job_steps` as an APPEND-ONLY audit row
 * (running → done/failed). This is NOT resumability: every run inserts a fresh
 * row and always executes `fn()` — no prior `done` step is ever skipped. The
 * guard against re-billing Veo on a retry is `clipsDone` in processVideo's
 * catch (it forces post-clip failures non-retryable), NOT this table.
 */
async function recordStep<T>(
  videoId: string,
  name: StepName,
  fn: () => Promise<T>,
): Promise<T> {
  const [row] = await db
    .insert(jobSteps)
    .values({ videoId, step: name, status: 'running', startedAt: new Date() })
    .returning();
  if (!row) throw new Error('failed to insert job_step');
  try {
    const result = await fn();
    await db
      .update(jobSteps)
      .set({ status: 'done', completedAt: new Date() })
      .where(eq(jobSteps.id, row.id));
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(jobSteps)
      .set({ status: 'failed', error: message, completedAt: new Date() })
      .where(eq(jobSteps.id, row.id));
    throw err;
  }
}

export interface ProcessVideoOptions {
  /**
   * Retained for worker-call compatibility. Atomic terminal claiming,
   * refunding, and notification are owned by the worker failed-event handler.
   */
  isFinalAttempt?: boolean;
  /** Exact durable paid-attempt generation carried by the BullMQ job. */
  attemptToken?: string;
}

export async function processVideo(
  videoId: string,
  options: ProcessVideoOptions = {},
): Promise<void> {
  const [v] = await db.select().from(videos).where(eq(videos.id, videoId));
  if (!v) throw new Error(`video ${videoId} not found`);
  if (options.attemptToken && v.attemptToken !== options.attemptToken) {
    console.warn(
      `[processVideo] video ${videoId} belongs to a newer attempt, skipping stale job`,
    );
    return;
  }
  // `processing` is valid for BullMQ retries of the same live attempt. A
  // terminal `failed` row may already have been refunded; replaying an old
  // outbox/job after eviction must never resurrect it into a free render.
  if (v.status !== 'queued' && v.status !== 'processing') {
    console.warn(`[processVideo] video ${videoId} is ${v.status}, skipping`);
    return;
  }

  // The job id is authoritative, while org identity is immutable for the
  // resource. Team reassignment may legitimately change userId mid-render, so
  // state transitions fence on id + durable org rather than mutable UI scope.
  const videoIdentity = and(
    eq(videos.id, videoId),
    options.attemptToken
      ? eq(videos.attemptToken, options.attemptToken)
      : undefined,
    v.orgId === null ? isNull(videos.orgId) : eq(videos.orgId, v.orgId),
  );

  const [processing] = await db
    .update(videos)
    .set({ status: 'processing', error: null })
    .where(and(videoIdentity, eq(videos.status, v.status)))
    .returning({ id: videos.id });
  if (!processing)
    throw new Error(`video ${videoId} changed before processing`);

  const [owner] = await db.select().from(users).where(eq(users.id, v.userId));

  // Team members inherit the COMPANY brand for consistent output; solo users /
  // un-branded orgs resolve to owner.brandName (today's value). Used for BOTH
  // the overlay and the closing card below.
  const brandName = (await resolveBrandName(v.userId)) ?? undefined;

  // The brokerage logo the agent already uploaded in Settings. Best-effort: a
  // missing or unreadable logo degrades to a wordmark-only brand, never to a
  // failed render (the Veo spend is not worth losing to a 404 on a PNG).
  let brandLogoPng: Buffer | undefined;
  const brandLogoKey = await resolveBrandLogoKey(v.userId);
  if (brandLogoKey) {
    try {
      brandLogoPng = await getObjectBuffer(brandLogoKey);
    } catch (err) {
      console.warn('[processVideo] brand logo download failed, skipping', err);
    }
  }

  const tmpFiles: string[] = [];
  const tmpDirs: string[] = [];
  // Once ANY clip has been generated the Veo spend is sunk. A failure from that
  // point on must NOT trigger a BullMQ retry, because a retry re-runs the whole
  // job and regenerates — re-bills — every already-generated clip (nothing is
  // persisted at clip granularity). We flip this true the moment the FIRST clip
  // lands (not after the whole clips step) so that a throw partway through the
  // loop — generateClip failing on clip 4, or "quality re-rolls exceeded" after
  // clip 1 — is treated as non-retryable. generateClip has its OWN withRetry for
  // transient 5xx (veo.ts), so job-level retry is the wrong layer for a single
  // clip's transient error anyway. The thrown error is marked non-retryable
  // below, the worker converts it to an UnrecoverableError, and the existing
  // failed-handler refund restores the credit.
  let clipsDone = false;
  try {
    // Legacy non-upload ('url') videos predate the upload-only pipeline and can
    // never succeed on retry. Fail PERMANENTLY (non-retryable) so the job marks
    // failed + refunds immediately instead of burning every BullMQ attempt
    // first. The catch honors the explicit retryable=false marker.
    if (v.inputType !== 'upload') {
      throw Object.assign(
        new Error(`unsupported video inputType '${v.inputType}' (upload-only)`),
        { retryable: false },
      );
    }
    const lang: Lang =
      v.language && (SUPPORTED_LANGUAGES as string[]).includes(v.language)
        ? (v.language as Lang)
        : localeToLang(owner?.locale);

    const { photos, listingMeta } = await recordStep(videoId, 'ingest', async () => {
      const uploadedPhotos = v.sourcePhotos ?? [];
      if (!uploadedPhotos.length) {
        throw new Error('upload ingest requires uploadedPhotos');
      }
      return ingestFromUpload(
        uploadedPhotos,
        (v.listingMeta as Partial<ListingMeta>) ?? undefined,
        lang,
      );
    });
    await db
      .update(videos)
      .set({
        sourcePhotos: photos,
        listingMeta: listingMeta as unknown as Record<string, unknown>,
      })
      .where(and(videoIdentity, eq(videos.status, 'processing')));

    const vibe = (v.vibe as Vibe) ?? 'cinematic';

    const videoEngineName = await resolveVideoEngineNameAsync();
    const videoEngine = resolveVideoEngine(videoEngineName);

    let clipPathsByAspect: Partial<Record<ClosingAspect, string[]>> | undefined;
    const clipPaths = await recordStep(videoId, 'clips', async () => {
      const paths: string[] = [];
      const portraitPaths: string[] = [];
      const squarePaths: string[] = [];
      let rerolls = 0;
      const heroes = photos.slice(0, CLIPS_PER_VIDEO);
      for (let i = 0; i < heroes.length; i++) {
        const photoKey = heroes[i]!;
        let cachedPhotoBuffer: Buffer | undefined;
        if (videoEngineName === 'slideshow') {
          try {
            cachedPhotoBuffer = await getObjectBuffer(photoKey);
          } catch {
            // Let SlideshowVideoEngine handle photoKey lookup or throw cleanly.
          }
        }
        let lastReason = '';
        let satisfied = false;
        while (!satisfied) {
          const clipResult =
            videoEngineName === 'openrouter'
              ? await generateClip({
                  prompt: buildPrompt(vibe),
                  imageR2Key: photoKey,
                })
              : await videoEngine.generateClip({
                  photoKey,
                  photoBuffer: cachedPhotoBuffer,
                  vibe,
                  clipIndex: i,
                  aspect: '16:9',
                });
          const { localPath } = clipResult;
          const expectedDuration =
            'durationSeconds' in clipResult &&
            typeof clipResult.durationSeconds === 'number' &&
            clipResult.durationSeconds > 0
              ? clipResult.durationSeconds
              : videoEngineName === 'slideshow'
                ? (Number(process.env.KEN_BURNS_CLIP_SECONDS) ||
                    env.KEN_BURNS_CLIP_SECONDS)
                : videoEngineName === 'fal'
                  ? // Each fal model has its own clip length and we do not
                    // request one, so a mismatch is not a defect. Rejecting it
                    // would re-bill every clip.
                    null
                  : env.VEO_DURATION_SECONDS;
          tmpFiles.push(localPath);
          if (videoEngine.generative) {
            clipsDone = true;
          }
          const probe = await probeClip(localPath);
          let q: { ok: boolean; reason?: string };
          try {
            const black = await blackFramePercent(
              localPath,
              probe.durationSeconds,
            );
            q = evaluateClip({ ...probe, blackFramePercent: black }, expectedDuration);
          } catch (probeErr) {
            q = {
              ok: false,
              reason: `black-frame probe failed (clip likely corrupt/undecodable): ${
                probeErr instanceof Error ? probeErr.message : String(probeErr)
              }`,
            };
          }
          if (q.ok) {
            paths.push(localPath);
            satisfied = true;
            break;
          }
          lastReason = q.reason ?? 'unknown';
          rerolls++;
          if (rerolls > MAX_REROLLS_PER_VIDEO) {
            throw new Error(`quality re-rolls exceeded: ${lastReason}`);
          }
        }

        // Studio-grade $0 Ken-Burns: render native oversampled 1440×2560 (9:16)
        // and 1440×1440 (1:1) clips so Reels/TikToks are razor-sharp with zero
        // crop-upscale blur from the 16:9 master.
        if (videoEngineName === 'slideshow') {
          for (const [nativeAspect, bucket] of [
            ['9:16', portraitPaths],
            ['1:1', squarePaths],
          ] as const) {
            const nativeClip = await videoEngine.generateClip({
              photoKey,
              photoBuffer: cachedPhotoBuffer,
              vibe,
              clipIndex: i,
              aspect: nativeAspect,
            });
            tmpFiles.push(nativeClip.localPath);
            bucket.push(nativeClip.localPath);
          }
        }
      }
      if (portraitPaths.length === paths.length && squarePaths.length === paths.length) {
        clipPathsByAspect = {
          '9:16': portraitPaths,
          '1:1': squarePaths,
        };
      }
      return paths;
    });
    // clipsDone was flipped true inside the loop the moment the first generative
    // clip landed, so any failure from here on is already non-retryable.

    // Narration is optional and its provider is a third party. By now the clips
    // may already be paid for (and not retryable), so an outage or a missing key
    // costs the voiceover, not the video. The step row keeps the failure.
    let voPath: string | undefined;
    if (v.voiceover) {
      try {
        voPath =
          (await recordStep(videoId, 'voiceover', () =>
            generateVoiceover(listingMeta, lang),
          )) ?? undefined;
      } catch (err) {
        console.error(
          '[processVideo] voiceover failed, continuing without narration',
          { videoId, err },
        );
      }
    }
    if (voPath) tmpFiles.push(voPath);
    const voiceoverDuration = voPath
      ? await probeAudioSeconds(voPath)
      : undefined;

    const overlayByAspect = await recordStep(videoId, 'overlay', async () => {
      const aspects: ClosingAspect[] = ['16:9', '9:16', '1:1'];
      const rendered = await Promise.all(
        aspects.map(
          async (aspect) =>
            [
              aspect,
              // Brand lives on its own layer (see brand-overlay.ts) so the
              // unbranded portal cut can omit it without a second Veo spend.
              await renderOverlayPng(listingMeta, {
                lang,
                aspect,
              }),
            ] as const,
        ),
      );
      return Object.fromEntries(rendered) as Record<ClosingAspect, Buffer>;
    });
    const overlayPng = overlayByAspect['16:9'];
    // overlay buffers are in-memory — no cleanup needed

    const brandByAspect = await Promise.all(
      (['16:9', '9:16', '1:1'] as ClosingAspect[]).map(async (aspect) => {
        const png = await renderBrandOverlayPng({
          aspect,
          brandName,
          brandLogoPng,
        });
        return [aspect, png] as const;
      }),
    );
    const brandOverlayForAspect = Object.fromEntries(
      brandByAspect.filter(
        (entry): entry is readonly [ClosingAspect, Buffer] => entry[1] !== null,
      ),
    ) as Partial<Record<ClosingAspect, Buffer>>;

    // ── Closing card ────────────────────────────────────────────────────────
    const [profile] = await db
      .select()
      .from(agentProfile)
      .where(eq(agentProfile.userId, v.userId));

    const closingTemplate = isClosingTemplate(v.closingCardTemplate)
      ? v.closingCardTemplate
      : isClosingTemplate(profile?.closingCardTemplate)
        ? profile.closingCardTemplate
        : DEFAULT_CLOSING_TEMPLATE;

    const agentCard: AgentCard = {
      displayName:
        profile?.displayName ?? owner?.email?.split('@')[0] ?? 'Agent',
      email: owner?.email ?? '',
      // The number buyers write to; the personal one is private.
      phone: (await loadWhatsappPairing(v.userId)).publicE164 ?? undefined,
      brandName,
      brandLogoPng,
      primaryColor: (profile?.palette as any)?.primary ?? undefined,
    };
    if (profile?.avatarR2Key) {
      try {
        agentCard.avatarPng = await getObjectBuffer(profile.avatarR2Key);
      } catch (err) {
        console.warn('[processVideo] avatar download failed, skipping', err);
      }
    }
    // Render the 16:9 card eagerly so the `closing` step still records work and
    // the value is available as a fallback; assemble re-renders per aspect.
    const closingCardPng = await recordStep(videoId, 'closing', () =>
      renderClosingCardPng(agentCard, {
        template: closingTemplate,
        aspect: '16:9',
        lang,
      }),
    );
    // closingCardPng is an in-memory Buffer, not a file path — no cleanup needed

    // ── Music loading ───────────────────────────────────────────────────────
    // The video is better than no video, so a failure here degrades gracefully
    // (renders without music) — but we record that it happened so the
    // completion email can tell the agent their chosen track was dropped,
    // rather than leaving them to notice the silence.
    let musicPath: string | undefined;
    let beatTimestamps: number[] | undefined;
    let musicOmitted = false;
    const musicTrackId = v.musicTrackId;
    if (musicTrackId) {
      try {
        const track = getMusicTrack(musicTrackId);
        if (track) {
          // Prefer bundled CC0 / PIPELINE_MUSIC_DIR tracks directly on disk
          // (zero R2 music seeding required); fall back to object storage only
          // if the local file is absent.
          const localTrack = await loadLocalMusicTrack(track.id);
          if (localTrack) {
            musicPath = localTrack.path;
          } else {
            const musicBytes = await getObjectBuffer(track.r2Key);
            const musicTmpDir = await mkdtemp(join(tmpdir(), 'reeltor-music-'));
            tmpDirs.push(musicTmpDir);
            musicPath = join(musicTmpDir, 'music.mp3');
            await writeFile(musicPath, musicBytes);
          }
          beatTimestamps = beatsFromBpm(track.bpm, track.durationSeconds);
        } else {
          // Track id set but not found in the catalog — also an omission.
          musicOmitted = true;
        }
      } catch (err) {
        console.error(
          '[processVideo] music loading failed, continuing without music',
          {
            videoId,
            musicTrackId,
            err,
          },
        );
        musicPath = undefined;
        beatTimestamps = undefined;
        musicOmitted = true;
      }
    }

    const {
      master16x9Path,
      portrait9x16Path,
      square1x1Path,
      master16x9UnbrandedPath,
    } = await recordStep(videoId, 'assemble', () =>
      assemble({
        clipPaths,
        ...(clipPathsByAspect ? { clipPathsByAspect } : {}),
        overlayPng,
        overlayForAspect: overlayByAspect,
        brandOverlayForAspect:
          Object.keys(brandOverlayForAspect).length > 0
            ? brandOverlayForAspect
            : undefined,
        brandingSeconds: PORTAL_BRANDING_SECONDS,
        voiceoverMp3: voPath,
        voiceoverDuration,
        musicMp3: musicPath,
        agentCard,
        closingCardTemplate: closingTemplate,
        closingCardPng,
        beatTimestamps,
        lang,
        generative: videoEngine.generative,
      }),
    );

    // Track the assemble work directory (contains all 3 aspect outputs + temp
    // PNGs) for recursive cleanup.
    tmpDirs.push(dirname(master16x9Path));

    // Quality-gate the assembled master BEFORE uploading / marking ready. A
    // silently-broken ffmpeg assemble (empty/near-zero duration, wrong
    // resolution, all-black) must fail the job — and trigger the refund — not
    // hand the agent a dead file. clipsDone is already true here, so this throw
    // is non-retryable (retryable = !clipsDone), i.e. no Veo re-spend.
    const masterProbe = await probeClip(master16x9Path);
    // L40: a blackdetect failure on the master means we couldn't verify it isn't
    // all-black — fail the gate (and refund) rather than swallow it as 0% black
    // and hand the agent a possibly-dead file.
    let masterQ: { ok: boolean; reason?: string };
    try {
      const masterBlack = await blackFramePercent(
        master16x9Path,
        masterProbe.durationSeconds,
      );
      masterQ = evaluateMaster(
        {
          ...masterProbe,
          blackFramePercent: masterBlack,
        },
        '16:9',
      );
    } catch (probeErr) {
      masterQ = {
        ok: false,
        reason: `master black-frame probe failed (assemble likely broken): ${
          probeErr instanceof Error ? probeErr.message : String(probeErr)
        }`,
      };
    }
    if (!masterQ.ok) {
      throw new Error(
        `assembled master failed quality gate: ${masterQ.reason}`,
      );
    }

    // M3-video: also gate the 9:16, 1:1, and unbranded derivatives. Unlike the
    // 16:9 master these are soft-fail — the agent still gets the paid master.
    // Aspect-aware floors live in evaluateMaster (1080 short-edge natives
    // would fail the legacy fixed 1280×720 floor).
    //
    // Soft-fail strategy differs by path optionality on persistVideoOutputs:
    // - unbranded (optional): omit the path → never uploaded (true missing-
    //   derivative, same as a failed WhatsApp cut).
    // - portrait 9:16 / square 1:1 (still required strings today): always
    //   upload, then after ready null the columns + best-effort delete the
    //   R2 objects. Not crash-safe — brief window where broken keys are live.
    //   Making those paths optional lives in video-output-persistence (out of
    //   scope for this workstream).
    async function softGateDerivative(
      path: string | undefined,
      aspect: MasterAspect,
      label: string,
    ): Promise<string | undefined> {
      if (!path) return undefined;
      try {
        const probe = await probeClip(path);
        let black: number;
        try {
          black = await blackFramePercent(path, probe.durationSeconds);
        } catch (probeErr) {
          console.error(
            `[processVideo] ${label} black-frame probe failed, omitting derivative`,
            {
              videoId,
              err:
                probeErr instanceof Error ? probeErr.message : String(probeErr),
            },
          );
          return undefined;
        }
        const q = evaluateMaster(
          { ...probe, blackFramePercent: black },
          aspect,
        );
        if (!q.ok) {
          console.error(
            `[processVideo] ${label} failed quality gate, omitting derivative`,
            { videoId, reason: q.reason },
          );
          return undefined;
        }
        return path;
      } catch (err) {
        console.error(
          `[processVideo] ${label} probe failed, omitting derivative`,
          {
            videoId,
            err: err instanceof Error ? err.message : String(err),
          },
        );
        return undefined;
      }
    }

    const okPortraitPath = await softGateDerivative(
      portrait9x16Path,
      '9:16',
      '9:16 derivative',
    );
    const okSquarePath = await softGateDerivative(
      square1x1Path,
      '1:1',
      '1:1 derivative',
    );
    const okUnbrandedPath = await softGateDerivative(
      master16x9UnbrandedPath,
      '16:9',
      'unbranded 16:9 derivative',
    );

    // The WhatsApp cut is a derivative of an already-paid render. A failure here
    // must NEVER fail the video: the agent still gets the master, they just lose
    // the one-tap send until the next render.
    let whatsapp: { path: string; bytes: number; durationSeconds: number } | null =
      null;
    try {
      whatsapp = await renderWhatsAppCut(
        master16x9Path,
        join(dirname(master16x9Path), 'whatsapp.mp4'),
        { generative: videoEngine.generative },
      );
    } catch (err) {
      console.error('[processVideo] WhatsApp cut failed, continuing', {
        videoId,
        err,
      });
    }

    await recordStep(videoId, 'upload', async () => {
      const persisted = await persistVideoOutputs({
        videoId,
        expectedAttemptToken: v.attemptToken,
        expectedOrgId: v.orgId ?? null,
        cleanupUserIdSnapshot: v.userId,
        files: {
          master16x9Path,
          portrait9x16Path,
          square1x1Path,
          whatsappPath: whatsapp?.path,
          whatsappBytes: whatsapp?.bytes,
          whatsappSeconds: whatsapp?.durationSeconds,
          master16x9UnbrandedPath: okUnbrandedPath,
        },
        streamable: null,
      });

      const nullPatch: {
        outputPortraitR2Key?: null;
        r2Key9x16?: null;
        r2Key1x1?: null;
      } = {};
      const keysToDelete: string[] = [];
      if (!okPortraitPath) {
        nullPatch.outputPortraitR2Key = null;
        nullPatch.r2Key9x16 = null;
        keysToDelete.push(persisted.portraitKey, persisted.key9x16);
      }
      if (!okSquarePath) {
        nullPatch.r2Key1x1 = null;
        keysToDelete.push(persisted.key1x1);
      }
      if (Object.keys(nullPatch).length > 0) {
        await db
          .update(videos)
          .set(nullPatch)
          .where(eq(videos.id, videoId));
        for (const key of keysToDelete) {
          try {
            await deleteObject(key);
          } catch (delErr) {
            console.error(
              '[processVideo] failed to delete rejected derivative object',
              {
                videoId,
                key,
                err:
                  delErr instanceof Error ? delErr.message : String(delErr),
              },
            );
          }
        }
      }
    });

    // Video provenance is derivable and best-effort. Skip the generative_video
    // AI disclosure when VIDEO_ENGINE=slideshow (local FFmpeg Ken-Burns uses
    // original listing photos with zero generative video synthesis).
    if (videoEngine.generative) {
      try {
        await db.transaction((tx) =>
          recordMediaAiDisclosure(tx, {
            userId: v.userId,
            orgId: v.orgId ?? null,
            subjectKind: 'video',
            subjectId: videoId,
            originalR2Key: null,
            alteredR2Key: null,
            provider: videoEngine.name,
            model: videoEngine.model,
            technique: 'generative_video',
          }),
        );
      } catch (e) {
        console.error('[disclosure] video record failed', e);
      }
    }

    if (owner?.email) {
      // The video is already committed `ready` with its R2 keys above. A failure
      // sending the ready-email (transient Resend/network) must NOT fall into the
      // outer catch and corrupt a finished video into `failed` + refund. Log and
      // continue, exactly like the funnelEvents insert above.
      try {
        await notifyVideoReady({
          to: owner.email,
          address: listingMeta.address,
          videoId,
          appUrl: env.APP_URL,
          locale: owner.locale,
          musicOmitted,
        });
      } catch (mailErr) {
        console.error(
          '[processVideo] notifyVideoReady failed (video stays ready)',
          mailErr,
        );
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Bucket the raw message ONCE. The raw `message` (which can be 20 lines of
    // ffmpeg stderr with /tmp paths, or a raw R2/OpenRouter body) is kept ONLY
    // for the DB error column + Sentry; the bounded bucket key is what the
    // agent-facing email and the in-app display ever see.
    const bucket = sanitizeVideoError(message);
    // A failure after clip generation is not worth retrying — BullMQ would
    // re-run the whole job and regenerate (re-bill) every Veo clip for a step
    // that is deterministic or downstream of the spend. Mark it so the worker
    // converts it to an UnrecoverableError instead of burning another render.
    // Honor an explicit non-retryable marker (a permanent failure, e.g. a
    // legacy non-upload inputType); otherwise a pre-clip failure is retryable
    // and a post-clip one is not (Veo spend is sunk once a clip lands).
    const explicitlyNonRetryable =
      err != null &&
      typeof err === 'object' &&
      (err as { retryable?: boolean }).retryable === false;
    const retryable = explicitlyNonRetryable ? false : !clipsDone;
    if (err && typeof err === 'object') {
      (err as { retryable?: boolean }).retryable = retryable;
    }
    // Preserve diagnostics while leaving status=processing. The worker owns
    // the only queued|processing -> failed CAS; only its returned claimant may
    // refund and notify. Pre-marking failed here would strand the paid credit.
    await db
      .update(videos)
      .set({ error: message, errorDisplay: bucket })
      .where(and(videoIdentity, eq(videos.status, 'processing')));
    throw err;
  } finally {
    for (const f of tmpFiles) {
      try {
        await unlink(f);
      } catch {
        // best-effort cleanup
      }
    }
    for (const d of tmpDirs) {
      try {
        await rm(d, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  }
}
