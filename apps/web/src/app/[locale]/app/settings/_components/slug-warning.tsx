'use client';

import { useEffect, useState } from 'react';

// Warn the agent when they edit the slug input. They almost certainly
// don't realise that the URL is the public anchor — Realtor keeps a 301
// from the old slug, but Instagram bios, email signatures, and stamped
// videos won't auto-update.
export function SlugWarning({
  inputId,
  initialValue,
  message,
}: {
  inputId: string;
  initialValue: string;
  message: string;
}) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const input = document.getElementById(
      inputId,
    ) as HTMLInputElement | null;
    if (!input) return;
    const baseline = initialValue.trim();
    const handler = () => {
      setShow(input.value.trim() !== baseline && baseline.length > 0);
    };
    input.addEventListener('input', handler);
    return () => input.removeEventListener('input', handler);
  }, [inputId, initialValue]);

  if (!show) return null;
  return (
    <p
      role="alert"
      className="mt-2 rounded-md border surface-warning px-3 py-2 text-[12.5px] leading-relaxed"
    >
      {message}
    </p>
  );
}
