import type {
  BusyInterval,
  CalendarEventInput,
  CalendarProvider,
  CalendarTokens,
} from './provider';
import { mergeBusyIntervals } from './provider';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const FREEBUSY_URL = 'https://www.googleapis.com/calendar/v3/freeBusy';

export const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
] as const;

export interface GoogleFetchOpts {
  fetchImpl?: typeof fetch;
  clientId?: string;
  clientSecret?: string;
}

/**
 * Pull credential overrides off a method args object. GoogleProvider methods
 * widen CalendarProvider signatures with `& GoogleFetchOpts`, so the
 * implementation parameter type is a union that is not assignable to
 * `GoogleFetchOpts` directly under TypeScript's excess-property checks.
 */
function pickGoogleFetchOpts(opts: unknown): GoogleFetchOpts {
  if (!opts || typeof opts !== 'object') return {};
  const o = opts as GoogleFetchOpts;
  return {
    fetchImpl: o.fetchImpl,
    clientId: o.clientId,
    clientSecret: o.clientSecret,
  };
}

const GOOGLE_CALENDAR_SETTING_KEYS = [
  'GOOGLE_CALENDAR_CLIENT_ID',
  'GOOGLE_CALENDAR_CLIENT_SECRET',
] as const;

async function resolveCredentials(opts?: GoogleFetchOpts): Promise<{
  clientId: string;
  clientSecret: string;
  fetchImpl: typeof fetch;
}> {
  let live: Partial<Record<(typeof GOOGLE_CALENDAR_SETTING_KEYS)[number], string | undefined>> = {};
  if (opts?.clientId === undefined || opts?.clientSecret === undefined) {
    try {
      const mod = await import('@reeltor/db');
      if (typeof mod.getSettings === 'function') {
        live = await mod.getSettings(GOOGLE_CALENDAR_SETTING_KEYS);
      }
    } catch {
      // DB-free unit tests fall back to process.env.
    }
  }
  const clientId =
    opts?.clientId ??
    live.GOOGLE_CALENDAR_CLIENT_ID ??
    process.env.GOOGLE_CALENDAR_CLIENT_ID ??
    '';
  const clientSecret =
    opts?.clientSecret ??
    live.GOOGLE_CALENDAR_CLIENT_SECRET ??
    process.env.GOOGLE_CALENDAR_CLIENT_SECRET ??
    '';
  return {
    clientId,
    clientSecret,
    fetchImpl: opts?.fetchImpl ?? fetch,
  };
}

/** Total freeBusy parser: unknown shapes and bad dates yield []. */
export function parseGoogleFreeBusy(body: unknown): BusyInterval[] {
  if (!body || typeof body !== 'object') return [];
  const calendars = (body as { calendars?: unknown }).calendars;
  if (!calendars || typeof calendars !== 'object') return [];
  const intervals: BusyInterval[] = [];
  for (const cal of Object.values(calendars as Record<string, unknown>)) {
    if (!cal || typeof cal !== 'object') continue;
    const busy = (cal as { busy?: unknown }).busy;
    if (!Array.isArray(busy)) continue;
    for (const row of busy) {
      if (!row || typeof row !== 'object') continue;
      const start = (row as { start?: unknown }).start;
      const end = (row as { end?: unknown }).end;
      if (typeof start !== 'string' || typeof end !== 'string') continue;
      const startUtc = new Date(start);
      const endUtc = new Date(end);
      if (Number.isNaN(startUtc.getTime()) || Number.isNaN(endUtc.getTime()))
        continue;
      intervals.push({ startUtc, endUtc });
    }
  }
  return mergeBusyIntervals(intervals);
}

type GoogleProvider = CalendarProvider & {
  exchangeCode(
    args: {
      code: string;
      redirectUri: string;
    } & GoogleFetchOpts,
  ): Promise<CalendarTokens & { accountEmail: string | null }>;
  refresh(
    refreshToken: string,
    opts?: GoogleFetchOpts,
  ): Promise<CalendarTokens | null>;
  listBusy(
    args: {
      tokens: CalendarTokens;
      calendarId: string;
      fromUtc: Date;
      toUtc: Date;
    } & GoogleFetchOpts,
  ): Promise<BusyInterval[]>;
  upsertEvent(
    args: {
      tokens: CalendarTokens;
      calendarId: string;
      event: CalendarEventInput;
    } & GoogleFetchOpts,
  ): Promise<string>;
  deleteEvent(
    args: {
      tokens: CalendarTokens;
      calendarId: string;
      externalEventId: string;
    } & GoogleFetchOpts,
  ): Promise<void>;
};

export const googleCalendarProvider: GoogleProvider = {
  id: 'google',
  scopes: [...GOOGLE_CALENDAR_SCOPES],

  async exchangeCode(args) {
    const { clientId, clientSecret, fetchImpl } = await resolveCredentials(
      pickGoogleFetchOpts(args),
    );
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: args.code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: args.redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`google token exchange failed (${res.status}): ${text}`);
    }
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) throw new Error('google token exchange missing access_token');
    let accountEmail: string | null = null;
    try {
      const infoRes = await fetchImpl(USERINFO_URL, {
        headers: { authorization: `Bearer ${json.access_token}` },
      });
      if (infoRes.ok) {
        const info = (await infoRes.json()) as { email?: string };
        accountEmail = info.email ?? null;
      }
    } catch {
      accountEmail = null;
    }
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresAt:
        typeof json.expires_in === 'number'
          ? new Date(Date.now() + json.expires_in * 1000)
          : null,
      accountEmail,
    };
  },

  async refresh(refreshToken, opts?) {
    const { clientId, clientSecret, fetchImpl } = await resolveCredentials(
      pickGoogleFetchOpts(opts),
    );
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // Only treat a real grant revocation as null; anything else retries.
      if (res.status === 400 && text.includes('invalid_grant')) return null;
      throw new Error(`google token refresh failed (${res.status}): ${text}`);
    }
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) throw new Error('google refresh missing access_token');
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? refreshToken,
      expiresAt:
        typeof json.expires_in === 'number'
          ? new Date(Date.now() + json.expires_in * 1000)
          : null,
    };
  },

  async listBusy(args) {
    const fetchImpl = pickGoogleFetchOpts(args).fetchImpl ?? fetch;
    const res = await fetchImpl(FREEBUSY_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${args.tokens.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        timeMin: args.fromUtc.toISOString(),
        timeMax: args.toUtc.toISOString(),
        items: [{ id: args.calendarId }],
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`google freeBusy failed (${res.status}): ${text}`);
    }
    const body = await res.json().catch(() => null);
    return parseGoogleFreeBusy(body);
  },

  async upsertEvent(args) {
    const fetchImpl = pickGoogleFetchOpts(args).fetchImpl ?? fetch;
    const calId = encodeURIComponent(args.calendarId);
    const body = {
      summary: args.event.summary,
      description: args.event.description,
      location: args.event.location,
      start: { dateTime: args.event.startUtc.toISOString() },
      end: { dateTime: args.event.endUtc.toISOString() },
      extendedProperties: {
        private: { reeltorViewingId: args.event.sourceId },
      },
    };
    const existing = args.event.externalEventId;
    const url = existing
      ? `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(existing)}`
      : `https://www.googleapis.com/calendar/v3/calendars/${calId}/events`;
    const res = await fetchImpl(url, {
      method: existing ? 'PATCH' : 'POST',
      headers: {
        authorization: `Bearer ${args.tokens.accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`google upsertEvent failed (${res.status}): ${text}`);
    }
    const json = (await res.json()) as { id?: string };
    if (!json.id) throw new Error('google upsertEvent missing id');
    return json.id;
  },

  async deleteEvent(args) {
    const fetchImpl = pickGoogleFetchOpts(args).fetchImpl ?? fetch;
    const calId = encodeURIComponent(args.calendarId);
    const evtId = encodeURIComponent(args.externalEventId);
    const res = await fetchImpl(
      `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${evtId}`,
      {
        method: 'DELETE',
        headers: { authorization: `Bearer ${args.tokens.accessToken}` },
      },
    );
    // 404/410 = already gone; not an error for our callers.
    if (res.ok || res.status === 404 || res.status === 410) return;
    const text = await res.text().catch(() => '');
    throw new Error(`google deleteEvent failed (${res.status}): ${text}`);
  },
};
