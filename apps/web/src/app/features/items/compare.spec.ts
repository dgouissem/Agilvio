import { describe, expect, it } from 'vitest';
import { same } from './compare-page';

describe('comparing versions (US-214)', () => {
  it('treats missing, empty text and empty lists as the same', () => {
    expect(same(undefined, '')).toBe(true);
    expect(same(null, [])).toBe(true);
    expect(same('', 'x')).toBe(false);
  });

  it('compares tables by content, not key order or blank cells', () => {
    expect(same([{ a: '1', b: '' }], [{ a: '1' }])).toBe(true);
    expect(same([{ a: '1', b: '2' }], [{ b: '2', a: '1' }])).toBe(true);
    expect(same([{ a: '1' }], [{ a: '2' }])).toBe(false);
    expect(same(['x', 'y'], ['y', 'x'])).toBe(false);
  });
});
