'use client';

import { PUBLIC_PROFILE_FIELDS, type ProfilePublicField } from '@/lib/profile-completeness';
import { APP_BTN_PRIMARY } from '@/components/app-chrome';

const anchors: Record<ProfilePublicField, string> = {
  avatar: 'profile-avatar-control', specialty: 'specialty', city: 'city', bio: 'bio',
};

export function ProfileCompletionCard(props: {
  gaps: ProfilePublicField[];
  labels: { title: string; body: string; complete: string; cta: string; missing: string };
  fieldLabels: Record<ProfilePublicField, string>;
}) {
  const total = PUBLIC_PROFILE_FIELDS.length;
  const completed = total - props.gaps.length;
  const percent = Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
  const first = props.gaps[0];
  return (
    <div className="mb-8 border-y border-white/[0.08] py-5">
      <div className="flex items-baseline justify-between gap-4">
        <p className="font-display text-lg font-semibold tracking-tight text-neutral-100">{props.labels.title}</p>
        <span className="font-mono text-xs tabular-nums text-sand-200">{percent}%</span>
      </div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={props.labels.title} className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
        <div className="h-full rounded-full bg-sand-300 transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-3 text-sm leading-relaxed text-neutral-400">{first ? props.labels.body : props.labels.complete}</p>
      {first && <>
        <p className="mt-2 text-xs text-neutral-400">{props.labels.missing}: {props.gaps.map((gap) => props.fieldLabels[gap]).join(' · ')}</p>
        <a
          href={`#${anchors[first]}`}
          onClick={() => {
            const control = document.getElementById(anchors[first]);
            const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
            control?.scrollIntoView?.({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
            control?.focus();
          }}
          className={`mt-4 ${APP_BTN_PRIMARY}`}
        >
          {props.labels.cta} {props.fieldLabels[first]}
        </a>
      </>}
    </div>
  );
}
