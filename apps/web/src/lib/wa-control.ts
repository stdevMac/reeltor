/**
 * Web-side wiring of the WA control bus.
 *
 * The publisher is reused across requests (one Redis connection per
 * process). Subscribers are created on-demand by SSE handlers — each SSE
 * stream owns its own Redis subscription so closing the response also
 * closes the subscription. That avoids fan-out leaks during dev hot-reload.
 */
import IORedis from 'ioredis';
import {
  WaControlPublisher,
  WaControlSubscriber,
  WaOutboundPublisher,
} from '@reeltor/messaging';
import { env } from '@/env';

declare global {
  // eslint-disable-next-line no-var
  var __reeltorWaPublisher__: WaControlPublisher | undefined;
  // eslint-disable-next-line no-var
  var __reeltorWaPubRedis__: IORedis | undefined;
  // eslint-disable-next-line no-var
  var __reeltorWaOutboundPublisher__: WaOutboundPublisher | undefined;
}

function makePublisher(): WaControlPublisher {
  const client = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  globalThis.__reeltorWaPubRedis__ = client;
  return new WaControlPublisher(client);
}

export const waPublisher: WaControlPublisher =
  globalThis.__reeltorWaPublisher__ ??
  (globalThis.__reeltorWaPublisher__ = makePublisher());

/**
 * Publisher for first-touch outbound commands (Track 5). Reuses the same
 * Redis publish connection as `waPublisher` — pubsub on ioredis is
 * lightweight and there's no benefit to a second socket here.
 */
export const waOutboundPublisher: WaOutboundPublisher =
  globalThis.__reeltorWaOutboundPublisher__ ??
  (globalThis.__reeltorWaOutboundPublisher__ = new WaOutboundPublisher(
    (globalThis.__reeltorWaPubRedis__ ??
      (() => {
        const c = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
        globalThis.__reeltorWaPubRedis__ = c;
        return c;
      })()) as IORedis,
  ));

/**
 * Builds a fresh subscriber bound to a NEW Redis client. The caller MUST
 * close `redis` when they're done streaming.
 */
export function makeWaSubscriber(): {
  subscriber: WaControlSubscriber;
  redis: IORedis;
} {
  const redis = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  return { subscriber: new WaControlSubscriber(redis), redis };
}
