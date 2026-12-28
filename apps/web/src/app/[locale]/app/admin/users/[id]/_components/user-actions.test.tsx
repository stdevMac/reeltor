// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { UserActions } from './user-actions';

const router = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => router,
}));

describe('UserActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
    });
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: { randomUUID: () => 'nonce-12345678' },
    });
  });

  it('returns to the users list after delete', async () => {
    render(
      <UserActions
        userId="user-1"
        email="agent@example.com"
        locale="en"
        ownedTeam={null}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('Type: DELETE agent@example.com'), {
      target: { value: 'DELETE agent@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /delete permanently/i }));

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/admin/users/user-1',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
    expect(router.push).toHaveBeenCalledWith('/en/app/admin/users');
  });
});
