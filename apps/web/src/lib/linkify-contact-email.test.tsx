// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { linkifyContactEmails } from './linkify-contact-email';

describe('linkifyContactEmails', () => {
  it('turns bare support@example.com into a real mailto anchor', () => {
    const nodes = linkifyContactEmails(
      'Questions, complaints, or legal notices: support@example.com.',
    );
    const { container } = render(<p>{nodes}</p>);
    const a = container.querySelector('a[href="mailto:support@example.com"]');
    expect(a).toBeTruthy();
    expect(a?.textContent).toBe('support@example.com');
    expect(container.textContent).toContain('Questions, complaints');
  });

  it('does not invent emails that are not in the source string', () => {
    const nodes = linkifyContactEmails('No contact address here.');
    const { container } = render(<p>{nodes}</p>);
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe('No contact address here.');
  });
});
