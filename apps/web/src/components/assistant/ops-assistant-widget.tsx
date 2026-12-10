'use client';

import { useCallback, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  ChatShell,
  type AssistantAction,
  type AssistantStructuredResponse,
} from '@/components/assistant/chat-shell';
import { trackAssistantEvent } from '@/lib/assistant/analytics-client';

interface OpsAssistantWidgetProps {
  locale: string;
  setupIncomplete?: boolean;
  setupNudge?: string;
  labels: {
    open: string;
    close: string;
    placeholder: string;
    send: string;
    typing: string;
    error: string;
    lockedError?: string;
    retry: string;
    aiDisclosure: string;
    thumbsUp: string;
    thumbsDown: string;
  };
  suggestions: string[];
}

export function OpsAssistantWidget({
  locale,
  setupIncomplete,
  setupNudge,
  labels,
  suggestions,
}: OpsAssistantWidgetProps) {
  const pathname = usePathname();
  const [threadId, setThreadId] = useState<string | undefined>();

  const activeTab = (() => {
    const match = pathname.match(/\/app\/[^/]+\/([^/?]+)/);
    return match?.[1] ?? 'home';
  })();
  // On a phone the thread page pins its compose bar to the bottom edge; the
  // launcher would sit on the Send button. The agent is mid-conversation
  // there anyway, so the helper waits until they leave the thread.
  const onInboxThread = /\/app\/inbox\/[^/?]+/.test(pathname);

  const onSend = useCallback(
    async (message: string): Promise<AssistantStructuredResponse> => {
      trackAssistantEvent('ops_assistant_message_sent', { activeTab });
      const res = await fetch('/api/ops-assistant/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: crypto.randomUUID(),
          threadId,
          message,
          locale,
          activePage: pathname,
          activeTab,
        }),
      });
      if (!res.ok) {
        if (res.status === 403) {
          return {
            answer: labels.lockedError ?? labels.error,
            actions: [],
            follow_ups: [],
          };
        }
        throw new Error('chat failed');
      }
      const json = (await res.json()) as {
        threadId: string;
        messageId: string;
        response: AssistantStructuredResponse;
      };
      setThreadId(json.threadId);
      // messageId rides on the response so ChatShell can wire feedback to the
      // persisted assistant row.
      return { ...json.response, messageId: json.messageId };
    },
    [threadId, locale, pathname, activeTab, labels.error, labels.lockedError],
  );

  const onActionClick = useCallback((action: AssistantAction) => {
    trackAssistantEvent('ops_assistant_action_clicked', {
      label: action.label,
    });
    if (action.kind === 'handoff' && action.href) {
      const [path, prompt] = action.href.split('|');
      try {
        if (prompt)
          sessionStorage.setItem('reeltor:ops-strategy-handoff', prompt);
      } catch {
        /* ignore */
      }
      if (path) window.location.href = path;
    }
    if (/support|escalat/i.test(action.label)) {
      trackAssistantEvent('ops_support_escalated');
    }
  }, []);

  const onFeedback = useCallback(async (rating: 1 | -1, messageId: string) => {
    // ChatShell passes response.messageId when present; local turn keys are
    // not valid UUIDs and the API will reject them.
    if (!/^[0-9a-f-]{36}$/i.test(messageId)) return;
    await fetch('/api/ops-assistant/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId, rating }),
    });
  }, []);

  return (
    <ChatShell
      labels={labels}
      suggestions={suggestions}
      showFeedback
      compactLauncherOnMobile
      hideLauncherOnMobile={onInboxThread}
      proactiveNudge={setupIncomplete ? (setupNudge ?? null) : null}
      onOpen={() => trackAssistantEvent('ops_assistant_open', { activeTab })}
      onSend={onSend}
      onActionClick={onActionClick}
      onRetry={() => trackAssistantEvent('ops_assistant_retry')}
      onFeedback={onFeedback}
    />
  );
}
