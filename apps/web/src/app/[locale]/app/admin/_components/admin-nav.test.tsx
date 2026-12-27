import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/en/app/admin' }));

import { AdminNav } from './admin-nav';

describe('AdminNav', () => {
  it('only links to admin pages that exist', () => {
    const html = renderToStaticMarkup(
      <AdminNav
        locale="en"
        labels={{ overview: 'o', users: 'u', ops: 'p', audit: 'a', backToApp: 'b' }}
      />,
    );
    const segments = [...html.matchAll(/href="\/en\/app\/admin\/?([^"]*)"/g)].map((m) => m[1]!);
    expect(segments.length).toBeGreaterThan(1);
    for (const segment of segments) {
      expect(existsSync(resolve(__dirname, '..', segment, 'page.tsx')), segment).toBe(true);
    }
  });
});
