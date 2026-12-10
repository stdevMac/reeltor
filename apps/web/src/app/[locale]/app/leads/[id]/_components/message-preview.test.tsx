// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MessagePreview } from './message-preview';
import { formatLocalClock } from '@/lib/day-range';

afterEach(() => {
  cleanup();
});

// The Kapso voice-note content string the runner sometimes persists as a
// message body — internal URL + size/type metadata that must never reach the UI.
const AUDIO_BLOB =
  'Audio attached (a.ogg) [Size: 4.3 KB | Type: audio/opus] URL: https://app.kapso.ai/x/a.ogg Transcript: [pause]';

describe('MessagePreview', () => {
  it('A4: renders a voice chip, not the raw audio blob', () => {
    render(
      <MessagePreview
        direction="in"
        bodyText={AUDIO_BLOB}
        createdAt="2026-06-06T12:00:00Z"
        locale="en"
        timeZone="UTC"
        buyerLabel="+971..."
        agentLabel="Realtor AI"
        youLabel="You"
        voiceLabel="Voice message"
      />,
    );
    expect(screen.queryByText(/app\.kapso\.ai/)).toBeNull();
    expect(screen.getByText('Voice message')).toBeTruthy();
  });

  it('A4: escalation rows surface the extracted ask, not raw plumbing', () => {
    render(
      <MessagePreview
        direction="escalation_out"
        bodyText={
          '[Realtor · 04:05] C asked:\n> "cuantos pisos tiene"\nWhat should I tell them? [#POQ] https://x/inbox/1'
        }
        createdAt="2026-06-06T12:00:00Z"
        locale="en"
        timeZone="UTC"
        buyerLabel="b"
        agentLabel="a"
        youLabel="You"
        voiceLabel="Voice message"
      />,
    );
    expect(screen.getByText(/cuantos pisos tiene/)).toBeTruthy();
    expect(screen.queryByText(/#POQ/)).toBeNull();
  });

  // Authorship trust: a hand-typed agent reply persists as direction='out',
  // aiMeta=null. It must read as "You", never "Realtor AI" — otherwise the
  // lead page lies about who replied and contradicts the inbox transcript.
  it('attributes a human-agent reply (aiMeta=null) to the You label', () => {
    render(
      <MessagePreview
        direction="out"
        bodyText="Sure, I can show you the unit Thursday."
        createdAt="2026-06-06T12:00:00Z"
        locale="en"
        timeZone="UTC"
        buyerLabel="Buyer"
        agentLabel="Realtor AI"
        youLabel="You"
        voiceLabel="Voice message"
        aiMeta={null}
      />,
    );
    expect(screen.getByText('You')).toBeTruthy();
    expect(screen.queryByText('Realtor AI')).toBeNull();
  });

  it('attributes the voseo You label (es-AR) to a human-agent reply', () => {
    render(
      <MessagePreview
        direction="out"
        bodyText="Sí, dale, coordinamos."
        createdAt="2026-06-06T12:00:00Z"
        locale="es-AR"
        timeZone="America/Argentina/Buenos_Aires"
        buyerLabel="Comprador"
        agentLabel="Realtor IA"
        youLabel="Vos"
        voiceLabel="Mensaje de voz"
        aiMeta={null}
      />,
    );
    expect(screen.getByText('Vos')).toBeTruthy();
    expect(screen.queryByText('Realtor IA')).toBeNull();
  });

  it('keeps the Realtor-AI label for an AI-authored reply (aiMeta.source=ai_assist)', () => {
    render(
      <MessagePreview
        direction="out"
        bodyText="Yes, still available — want to book a viewing?"
        createdAt="2026-06-06T12:00:00Z"
        locale="en"
        timeZone="UTC"
        buyerLabel="Buyer"
        agentLabel="Realtor AI"
        youLabel="You"
        voiceLabel="Voice message"
        aiMeta={{ source: 'ai_assist' }}
      />,
    );
    expect(screen.getByText('Realtor AI')).toBeTruthy();
    expect(screen.queryByText('You')).toBeNull();
  });

  it('renders the buyer label for an inbound message', () => {
    render(
      <MessagePreview
        direction="in"
        bodyText="Is this still available?"
        createdAt="2026-06-06T12:00:00Z"
        locale="en"
        timeZone="UTC"
        buyerLabel="Buyer"
        agentLabel="Realtor AI"
        youLabel="You"
        voiceLabel="Voice message"
      />,
    );
    expect(screen.getByText('Buyer')).toBeTruthy();
    expect(screen.queryByText('Realtor AI')).toBeNull();
    expect(screen.queryByText('You')).toBeNull();
  });

  it('formats the clock in the agent timezone, not the runtime zone', () => {
    const at = '2026-09-07T20:00:00.000Z';
    render(
      <MessagePreview
        direction="in"
        bodyText="Hello"
        createdAt={at}
        locale="en"
        timeZone="Asia/Tokyo"
        buyerLabel="Buyer"
        agentLabel="Realtor AI"
        youLabel="You"
        voiceLabel="Voice message"
      />,
    );
    const tokyo = formatLocalClock('en', 'Asia/Tokyo', new Date(at), {
      hour: '2-digit',
      minute: '2-digit',
      month: 'short',
      day: 'numeric',
    });
    const utc = formatLocalClock('en', 'UTC', new Date(at), {
      hour: '2-digit',
      minute: '2-digit',
      month: 'short',
      day: 'numeric',
    });
    expect(tokyo).not.toBe(utc);
    expect(screen.getByText(tokyo)).toBeTruthy();
    expect(screen.queryByText(utc)).toBeNull();
  });
});
