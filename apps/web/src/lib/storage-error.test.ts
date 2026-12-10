import { describe, expect, it } from 'vitest';
import { normalizeStorageError } from './storage-error';

describe('normalizeStorageError', () => {
  it('classifies known AWS failures without emitting provider text', () => {
    const error = Object.assign(new Error('Access denied'), {
      name: 'AccessDenied',
      $metadata: {
        httpStatusCode: 403,
        requestId: 'request-123',
        extendedRequestId: 'extended-456',
        httpHeaders: { authorization: 'Bearer secret-session-token' },
      },
      credentials: { accessKeyId: 'secret-access-key' },
      signedUrl: 'https://r2.example.test/object?X-Amz-Signature=secret',
      renderedPng: Buffer.from('private-rendered-png'),
      caption: 'private caption copy',
      brandText: 'private brand text',
      stack: 'private stack',
    });

    const normalized = normalizeStorageError(error);

    expect(normalized).toEqual({
      name: 'AccessDenied',
      message: 'Storage request was denied',
      httpStatusCode: 403,
      requestIdFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
      extendedRequestIdFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    expect(JSON.stringify(normalized)).not.toMatch(
      /secret|private|authorization|signature|request-123|extended-456/i,
    );
  });

  it('handles unknown thrown values without reflecting their content', () => {
    expect(normalizeStorageError(null)).toEqual({
      name: 'UnknownStorageError',
      message: 'Storage request failed',
    });
    expect(normalizeStorageError('Authorization: Bearer secret')).toEqual({
      name: 'UnknownStorageError',
      message: 'Storage request failed',
    });
    expect(normalizeStorageError({ arbitrary: 'private caption copy' })).toEqual(
      {
        name: 'UnknownStorageError',
        message: 'Storage request failed',
      },
    );
  });

  it.each(['constructor', 'toString', '__proto__'])(
    'does not classify inherited object key %s as a storage error name',
    (name) => {
      expect(normalizeStorageError({ name })).toEqual({
        name: 'UnknownStorageError',
        message: 'Storage request failed',
      });
    },
  );

  it('never reflects opaque provider text or raw request identifiers', () => {
    const opaqueName = 'OpaqueFailureA7B9C3D5';
    const userCopyMessage = 'A sunlit home made for your next chapter';
    const opaqueRequestId = 'request-A7H4J9M2Q6W8X3Z5P';
    const opaqueExtendedRequestId = 'Q7W9E2R4T6Y8U1I3O5P7A9S2D4F6G8H1';

    const normalized = normalizeStorageError({
      name: opaqueName,
      message: userCopyMessage,
      $metadata: {
        httpStatusCode: 418,
        requestId: opaqueRequestId,
        extendedRequestId: opaqueExtendedRequestId,
      },
    });

    expect(normalized).toEqual({
      name: 'UnknownStorageError',
      message: 'Storage request failed',
      httpStatusCode: 418,
      requestIdFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
      extendedRequestIdFingerprint: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    expect(JSON.stringify(normalized)).not.toContain(opaqueName);
    expect(JSON.stringify(normalized)).not.toContain(userCopyMessage);
    expect(JSON.stringify(normalized)).not.toContain(opaqueRequestId);
    expect(JSON.stringify(normalized)).not.toContain(opaqueExtendedRequestId);
  });

  it('bounds inputs and omits malformed request identifiers and status', () => {
    const normalized = normalizeStorageError({
      name: `Name-${'n'.repeat(500)}`,
      message: `Message-${'m'.repeat(2_000)}`,
      $metadata: {
        httpStatusCode: 999,
        requestId: `request\n${'r'.repeat(500)}`,
        extendedRequestId: `extended\u0000${'e'.repeat(500)}`,
      },
    });

    expect(normalized).toEqual({
      name: 'UnknownStorageError',
      message: 'Storage request failed',
    });
  });
});
