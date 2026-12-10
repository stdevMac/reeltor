import { describe, expect, it } from 'vitest';
import {
  CURSOR_STACK_MAX,
  parseCursorStack,
  pushCursor,
  popCursor,
} from './leads-pagination';

describe('leads cursor stack', () => {
  it('parses an empty or missing stack', () => {
    expect(parseCursorStack(undefined)).toEqual([]);
    expect(parseCursorStack('')).toEqual([]);
  });

  it('round-trips base64url cursors', () => {
    const stack = ['abc-1', 'def_2'];
    expect(parseCursorStack(stack.join('~'))).toEqual(stack);
  });

  it('drops entries that are not base64url so a crafted URL cannot inject', () => {
    expect(parseCursorStack('ok1~bad value~ok2')).toEqual(['ok1', 'ok2']);
  });

  it('caps the stack so the URL cannot grow without bound', () => {
    let stack: string[] = [];
    for (let i = 0; i < CURSOR_STACK_MAX + 5; i++) stack = pushCursor(stack, `c${i}`);
    expect(stack).toHaveLength(CURSOR_STACK_MAX);
    expect(stack.at(-1)).toBe(`c${CURSOR_STACK_MAX + 4}`);
  });

  it('pops back to the previous page', () => {
    const stack = ['c0', 'c1'];
    expect(popCursor(stack)).toEqual({ cursor: 'c1', stack: ['c0'] });
    expect(popCursor(['c0'])).toEqual({ cursor: 'c0', stack: [] });
    expect(popCursor([])).toEqual({ cursor: null, stack: [] });
  });
});
