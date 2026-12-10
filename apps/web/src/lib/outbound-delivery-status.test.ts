import { describe, expect, it } from 'vitest';
import { outboundDeliveryStatus } from './outbound-delivery-status';

describe('outboundDeliveryStatus', () => {
  it('treats null/empty meta as ok', () => {
    expect(outboundDeliveryStatus(null)).toBe('ok');
    expect(outboundDeliveryStatus(undefined)).toBe('ok');
    expect(outboundDeliveryStatus({})).toBe('ok');
  });

  it('maps pending / reserved / in_flight to pending', () => {
    expect(outboundDeliveryStatus({ delivery: 'pending' })).toBe('pending');
    expect(outboundDeliveryStatus({ deliveryState: 'reserved' })).toBe(
      'pending',
    );
    expect(outboundDeliveryStatus({ deliveryState: 'in_flight' })).toBe(
      'pending',
    );
    expect(outboundDeliveryStatus({ deliveryState: 'delivery_unknown' })).toBe(
      'pending',
    );
  });

  it('maps failed without outside_window to failed', () => {
    expect(outboundDeliveryStatus({ delivery: 'failed' })).toBe('failed');
    expect(
      outboundDeliveryStatus({
        delivery: 'failed',
        errorCode: 'send_failed',
      }),
    ).toBe('failed');
  });

  it('maps failed + outside_window distinctly', () => {
    expect(
      outboundDeliveryStatus({
        delivery: 'failed',
        deliveryState: 'failed',
        errorCode: 'outside_window',
      }),
    ).toBe('outside_window');
  });

  it('maps accepted as ok', () => {
    expect(
      outboundDeliveryStatus({
        delivery: 'accepted',
        deliveryState: 'accepted',
      }),
    ).toBe('ok');
  });
});
