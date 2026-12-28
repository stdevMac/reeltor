// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { LinkedText } from './linked-text';

afterEach(cleanup);

function linksIn(text: string) {
  const { container } = render(<LinkedText text={text} />);
  // Nothing of the message is lost or added.
  expect(container.textContent).toBe(text);
  return [...container.querySelectorAll('a')].map((a) => a.getAttribute('href'));
}

describe('LinkedText', () => {
  it.each([
    ['See it here: https://a.test/en/vi/aB3_x-', ['https://a.test/en/vi/aB3_x-']],
    ['See it here: https://a.test/en/vi/aB3_.', ['https://a.test/en/vi/aB3_']],
    ['(https://a.test/x), or http://b.test/y?z=1&w=2!', ['https://a.test/x', 'http://b.test/y?z=1&w=2']],
    ['https://a.test/plan_(b) ok', ['https://a.test/plan_(b)']],
    ['one\nhttps://a.test\ntwo', ['https://a.test']],
  ])('links %j', (text, links) => {
    expect(linksIn(text)).toEqual(links);
  });

  it.each([
    'no links',
    'javascript:alert(1)',
    'data:text/html,hi ftp://a.test',
    '<a href="x">x</a> <img src=x onerror=alert(1)>',
    'https://',
  ])('leaves %j as text', (text) => {
    expect(linksIn(text)).toEqual([]);
  });

  it('opens them apart, without a way back', () => {
    const { container } = render(<LinkedText text="https://a.test" />);
    const link = container.querySelector('a')!;
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
  });
});
