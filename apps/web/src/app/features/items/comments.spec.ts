import { describe, expect, it } from 'vitest';
import { mentionQuery, mentionsIn } from './comments';

const rita = { id: 'r', displayName: 'Rita Lopez' };
const dev = { id: 'd', displayName: 'Dev Shah' };

describe('mentions in comments (US-216)', () => {
  it('finds the @query being typed before the caret', () => {
    expect(mentionQuery('Hi @Ri', 6)).toBe('Ri');
    expect(mentionQuery('@', 1)).toBe('');
    expect(mentionQuery('mail me at a@b', 14)).toBeNull();
    expect(mentionQuery('Hi @Rita Lopez thanks', 21)).toBeNull();
  });

  it('keeps only the people still named in the text', () => {
    expect(mentionsIn('@Rita Lopez please look', [rita, dev])).toEqual(['r']);
    expect(mentionsIn('@Rita Lopez and @Dev Shah', [rita, dev, rita])).toEqual(['r', 'd']);
    expect(mentionsIn('nobody', [rita])).toEqual([]);
  });
});
