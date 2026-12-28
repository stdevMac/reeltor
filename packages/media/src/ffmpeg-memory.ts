import { availableParallelism } from 'node:os';

/**
 * Left alone, ffmpeg keeps more uncompressed frames in memory the more CPU cores
 * the host has, because a container sees the cores of its host. One 1080p encode
 * then outgrows the worker's 768 MB (`mem_limit` in deploy/docker-compose.yml)
 * and the kernel kills it half way. These bounds hold it near 300 MB.
 */

/** Before each video `-i`. */
export const DECODE_LIMITS = ['-threads', '1'];

/** Before `-filter_complex`. */
export const FILTER_LIMITS = ['-filter_complex_threads', '1'];

/** Among the options of an x264 output. */
export const ENCODE_LIMITS = [
  '-threads',
  String(Math.min(4, Math.max(2, availableParallelism()))),
  '-x264-params',
  'rc-lookahead=10',
];
