'use client';

import { useCallback, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  ChatShell,
  type AssistantAction,
  type AssistantStructuredResponse,
} from '@/components/assistant/chat-shell';
import { isSalesConciergePath } from '@/lib/assistant/concierge-paths';
import { trackAssistantEvent } from '@/lib/assistant/analytics-client';
import { conciergeClickEvents } from '@/lib/assistant/concierge-action-events';

const SESSION_KEY = 'reeltor:concierge-session';

interface SalesConciergeWidgetProps {
  locale: string;
  labels: {
    open: string;
    close: string;
    placeholder: string;
    send: string;
    typing: string;
    error: string;
    retry: string;
    aiDisclosure: string;
  };
  suggestions: string[];
}

async function mintConciergeSession(
  locale: string,
  pagePath: string,
): Promise<string | null> {
  const res = await fetch('/api/concierge/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ locale, pagePath }),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { sessionToken: string };
  return json.sessionToken;
}

export function SalesConciergeWidget({ locale, labels, suggestions }: SalesConciergeWidgetProps) {
  const pathname = usePathname();
  const stripped = pathname.replace(/^\/(en|es-AR|pt-BR)/, '') || '/';
  const allowed = isSalesConciergePath(stripped);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const sessionMintRef = useRef<Promise<string | null> | null>(null);

  const ensureSession = useCallback(async (): Promise<string | null> => {
    const existing =
      typeof window !== 'undefined' ? localStorage.getItem(SESSION_KEY) : null;
    if (existing) {
      setSessionToken(existing);
      return existing;
    }
    if (sessionMintRef.current) return sessionMintRef.current;

    const mintPromise = mintConciergeSession(locale, stripped);
    sessionMintRef.current = mintPromise;
    try {
      const token = await mintPromise;
      if (token) {
        localStorage.setItem(SESSION_KEY, token);
        setSessionToken(token);
      }
      return token;
    } finally {
      if (sessionMintRef.current === mintPromise) {
        sessionMintRef.current = null;
      }
    }
  }, [locale, stripped]);

  const onSend = useCallback(
    async (message: string): Promise<AssistantStructuredResponse> => {
      let token = sessionToken ?? (await ensureSession());
      if (!token) throw new Error('no session');

      trackAssistantEvent('concierge_message_sent', { locale });
      let res = await fetch('/api/concierge/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionToken: token,
          message,
          locale,
          pagePath: stripped,
        }),
      });

      // Reuse a replacement from another request, otherwise clear and re-mint once.
      if (res.status === 401) {
        const replacement = localStorage.getItem(SESSION_KEY);
        if (replacement && replacement !== token) {
          token = replacement;
          setSessionToken(replacement);
        } else {
          localStorage.removeItem(SESSION_KEY);
          setSessionToken(null);
          token = await ensureSession();
        }
        if (!token) throw new Error('no session');
        res = await fetch('/api/concierge/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            sessionToken: token,
            message,
            locale,
            pagePath: stripped,
          }),
        });
      }

      if (!res.ok) throw new Error('chat failed');
      const json = (await res.json()) as { response: AssistantStructuredResponse };
      return json.response;
    },
    [sessionToken, locale, stripped, ensureSession],
  );

  const onActionClick = useCallback((action: AssistantAction) => {
    trackAssistantEvent('concierge_action_clicked', { label: action.label, kind: action.kind });
    for (const event of conciergeClickEvents(action)) {
      trackAssistantEvent(event);
    }
  }, []);

  if (!allowed) return null;

  return (
    <ChatShell
      labels={labels}
      suggestions={suggestions}
      onOpen={() => trackAssistantEvent('concierge_open', { page: stripped })}
      onSend={onSend}
      onActionClick={onActionClick}
      onRetry={() => trackAssistantEvent('concierge_retry')}
    />
  );
}
