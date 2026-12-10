import { createHash } from 'node:crypto';

export interface SafeStorageError {
  name:
    | 'AccessDenied'
    | 'InvalidCredentials'
    | 'NotFound'
    | 'Throttled'
    | 'RequestTimeout'
    | 'StorageServiceError'
    | 'UnknownStorageError';
  message: string;
  httpStatusCode?: number;
  requestIdFingerprint?: string;
  extendedRequestIdFingerprint?: string;
}

const REQUEST_ID_MAX_LENGTH = 256;
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9+/=._:-]+$/;
const STORAGE_ERROR_NAMES: Record<string, SafeStorageError['name']> = {
  AccessDenied: 'AccessDenied',
  AccessDeniedException: 'AccessDenied',
  InvalidAccessKeyId: 'InvalidCredentials',
  SignatureDoesNotMatch: 'InvalidCredentials',
  ExpiredToken: 'InvalidCredentials',
  NoSuchBucket: 'NotFound',
  NoSuchKey: 'NotFound',
  NotFound: 'NotFound',
  SlowDown: 'Throttled',
  Throttling: 'Throttled',
  ThrottlingException: 'Throttled',
  RequestTimeout: 'RequestTimeout',
  RequestTimeoutException: 'RequestTimeout',
  ServiceUnavailable: 'StorageServiceError',
  InternalError: 'StorageServiceError',
};

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function readProperty(
  record: Record<string, unknown> | null,
  key: string,
): unknown {
  if (!record) return undefined;
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

function classifyName(value: unknown): SafeStorageError['name'] {
  if (
    typeof value !== 'string' ||
    !Object.prototype.hasOwnProperty.call(STORAGE_ERROR_NAMES, value)
  ) {
    return 'UnknownStorageError';
  }
  return STORAGE_ERROR_NAMES[value] ?? 'UnknownStorageError';
}

function httpStatusCode(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 100 &&
    value <= 599
    ? value
    : undefined;
}

function classifiedMessage(
  name: SafeStorageError['name'],
  status: number | undefined,
): string {
  if (status === 401 || status === 403) return 'Storage request was denied';
  if (status === 404) return 'Storage resource was not found';
  if (status === 408) return 'Storage request timed out';
  if (status === 429) return 'Storage request was throttled';
  if (status !== undefined && status >= 500) {
    return 'Storage service was unavailable';
  }
  switch (name) {
    case 'AccessDenied':
    case 'InvalidCredentials':
      return 'Storage request was denied';
    case 'NotFound':
      return 'Storage resource was not found';
    case 'Throttled':
      return 'Storage request was throttled';
    case 'RequestTimeout':
      return 'Storage request timed out';
    case 'StorageServiceError':
      return 'Storage service was unavailable';
    default:
      return 'Storage request failed';
  }
}

function requestIdFingerprint(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > REQUEST_ID_MAX_LENGTH ||
    !SAFE_REQUEST_ID_RE.test(value)
  ) {
    return undefined;
  }
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function normalizeStorageError(error: unknown): SafeStorageError {
  const errorRecord = recordValue(error);
  const metadata = recordValue(readProperty(errorRecord, '$metadata'));
  const name = classifyName(readProperty(errorRecord, 'name'));
  const status = httpStatusCode(readProperty(metadata, 'httpStatusCode'));
  const requestFingerprint = requestIdFingerprint(
    readProperty(metadata, 'requestId'),
  );
  const extendedRequestFingerprint = requestIdFingerprint(
    readProperty(metadata, 'extendedRequestId'),
  );

  return {
    name,
    message: classifiedMessage(name, status),
    ...(status === undefined ? {} : { httpStatusCode: status }),
    ...(requestFingerprint === undefined
      ? {}
      : { requestIdFingerprint: requestFingerprint }),
    ...(extendedRequestFingerprint === undefined
      ? {}
      : { extendedRequestIdFingerprint: extendedRequestFingerprint }),
  };
}
