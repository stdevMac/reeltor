type SessionStatus = {
  signedIn?: unknown;
  userId?: unknown;
};

async function fetchSessionStatus(): Promise<SessionStatus | null> {
  try {
    const res = await fetch('/api/session-status', {
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return (await res.json()) as SessionStatus;
  } catch {
    return null;
  }
}

export async function fetchSignedInStatus(): Promise<boolean> {
  const data = await fetchSessionStatus();
  return data?.signedIn === true;
}

/** Signed-in user id, or null when anonymous / the probe fails. */
export async function fetchSessionUserId(): Promise<string | null> {
  const data = await fetchSessionStatus();
  if (data?.signedIn !== true) return null;
  return typeof data.userId === 'string' && data.userId.length > 0
    ? data.userId
    : null;
}
