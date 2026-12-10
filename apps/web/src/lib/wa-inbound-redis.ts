import IORedis from 'ioredis';
import { WaInboundBacklog, WaInboundPublisher } from '@reeltor/messaging';

let _redis: IORedis | undefined;
let _publisher: WaInboundPublisher | undefined;
let _backlog: WaInboundBacklog | undefined;

function sharedRedis(): IORedis {
  if (!_redis) {
    _redis = new IORedis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
      maxRetriesPerRequest: null,
    });
  }
  return _redis;
}

/** Singleton inbound publisher on the shared Redis connection. */
export function waInboundPublisher(): WaInboundPublisher {
  if (!_publisher) _publisher = new WaInboundPublisher(sharedRedis());
  return _publisher;
}

/**
 * Singleton durable inbound backlog on the shared Redis connection. The webhook
 * pushes here when the live pub/sub publish reaches zero subscribers (wa-runner
 * deploying/restarting/crashed, or the connect→subscribe race) or throws — so a
 * verified buyer inbound is never silently lost. wa-runner drains it on
 * subscribe + on a short timer; recordInbound's providerMessageId idempotency
 * collapses any pub/sub-plus-backlog double delivery to one stored row.
 */
export function waInboundBacklog(): WaInboundBacklog {
  if (!_backlog) _backlog = new WaInboundBacklog(sharedRedis());
  return _backlog;
}
