import { describe, expect, it, vi } from 'vitest';
import {
  WA_STALL_HOURS,
  classifyWaHealth,
  formatWaAlarmEmail,
  runWaHealthAlarm,
  type WaHealthRow,
  type WaHealthAlarmDeps,
} from '../src/wa-health-alarm.js';

const NOW = new Date('2026-07-24T15:00:00Z');
const HOUR = 60 * 60 * 1000;

function row(over: Partial<WaHealthRow> = {}): WaHealthRow {
  return {
    userId: 'u1',
    email: 'agente@inmo.test',
    locale: 'es-AR',
    timezone: 'America/Argentina/Buenos_Aires',
    workJid: '5491100000000@s.whatsapp.net',
    lastConnectedAt: new Date(NOW.getTime() - 30 * 24 * HOUR),
    lastDisconnectReason: null,
    lastInboundAt: new Date(NOW.getTime() - 2 * HOUR),
    hadInboundBefore: true,
    ...over,
  };
}

describe('classifyWaHealth', () => {
  it('is ok for a paired number with recent inbound', () => {
    expect(classifyWaHealth(row(), NOW)).toBe('ok');
  });

  it('flags a disconnect reason as an outage', () => {
    expect(classifyWaHealth(row({ lastDisconnectReason: 'stream_error' }), NOW)).toBe(
      'disconnected',
    );
  });

  it('never alarms a number we disconnected intentionally', () => {
    expect(
      classifyWaHealth(row({ lastDisconnectReason: 'manual_disconnect' }), NOW),
    ).toBe('ignored');
  });

  it('flags a silent webhook only for a number that used to receive messages', () => {
    const silent = { lastInboundAt: new Date(NOW.getTime() - (WA_STALL_HOURS + 1) * HOUR) };
    expect(classifyWaHealth(row(silent), NOW)).toBe('stalled');
    expect(classifyWaHealth(row({ ...silent, hadInboundBefore: false }), NOW)).toBe('ok');
  });

  it('ignores a number that was never paired', () => {
    expect(classifyWaHealth(row({ workJid: null }), NOW)).toBe('ignored');
    expect(classifyWaHealth(row({ lastConnectedAt: null }), NOW)).toBe('ignored');
  });
});

describe('formatWaAlarmEmail', () => {
  it('tells the agent what broke and what to do, with no banned dashes', () => {
    const mail = formatWaAlarmEmail({
      locale: 'es-AR',
      state: 'disconnected',
      appUrl: 'https://example.com',
    });
    expect(mail.bodyHtml).toContain('https://example.com/es-AR/app/whatsapp');
    expect(mail.bodyHtml).not.toMatch(/[–—]/);
    expect(mail.subject.length).toBeGreaterThan(0);
  });
});

describe('runWaHealthAlarm', () => {
  function deps(over: Partial<WaHealthAlarmDeps> = {}): WaHealthAlarmDeps {
    return {
      now: () => NOW,
      listSessions: vi.fn(async () => [row({ lastDisconnectReason: 'stream_error' })]),
      claimAlarm: vi.fn(async () => true),
      releaseAlarm: vi.fn(async () => {}),
      sendEmail: vi.fn(async () => ({ sent: true })),
      alertOperator: vi.fn(async () => {}),
      appUrl: 'https://example.com',
      ...over,
    };
  }

  it('alarms both the agent and the operator once per local day', async () => {
    const d = deps();
    expect(await runWaHealthAlarm(d)).toEqual({ alarmed: 1, healthy: 0, skipped: 0 });
    expect(d.alertOperator).toHaveBeenCalledOnce();
    expect(d.claimAlarm).toHaveBeenCalledWith('u1', '2026-07-24');
  });

  it('stays silent on a healthy account', async () => {
    const d = deps({ listSessions: vi.fn(async () => [row()]) });
    expect(await runWaHealthAlarm(d)).toEqual({ alarmed: 0, healthy: 1, skipped: 0 });
    expect(d.sendEmail).not.toHaveBeenCalled();
  });

  it('still alerts the operator when the agent email did not go out', async () => {
    const d = deps({ sendEmail: vi.fn(async () => ({ sent: false })) });
    expect(await runWaHealthAlarm(d)).toEqual({ alarmed: 0, healthy: 0, skipped: 1 });
    expect(d.alertOperator).toHaveBeenCalledOnce();
    expect(d.releaseAlarm).toHaveBeenCalledWith('u1', '2026-07-24');
  });

  it('does not re-alarm the same agent twice in one day', async () => {
    const d = deps({ claimAlarm: vi.fn(async () => false) });
    expect(await runWaHealthAlarm(d)).toEqual({ alarmed: 0, healthy: 0, skipped: 1 });
    expect(d.sendEmail).not.toHaveBeenCalled();
  });
});
