'use client';

import { ArrowLeft } from '@phosphor-icons/react';

export function BackArrow({ size = 15 }: { size?: number }) {
  return <ArrowLeft size={size} className="shrink-0" aria-hidden="true" />;
}
