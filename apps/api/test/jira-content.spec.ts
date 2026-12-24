/** US-1905: an approved item in Jira's own text format, in English and French, and read back as plain text. */
import { describe, expect, it } from 'vitest';
import type { ApprovedItem } from '../src/integrations/project-tools/connector.js';
import { adfText, sameText, type AdfNode } from '../src/integrations/jira/adf.js';
import { jiraContent } from '../src/integrations/jira/content.js';

const LINK = 'https://app.example/projects/p/items/i?a=1&b=2';
const item = (over: Partial<ApprovedItem>): ApprovedItem => ({ id: '0b0c1d2e', projectId: 'p', code: 'US-0003', title: 'Upload ID', stage: 'user_story', version: 2, language: 'en', tags: [], data: {}, ...over });
const story = item({
  tags: ['mobile app', 'KYC'],
  data: {
    persona: 'new customer',
    need: 'to upload my ID for $& <b>free</b>',
    benefit: 'my account opens',
    description: 'First line\nSecond line\n\nAfter a gap',
    priority: '2',
    acceptance_criteria: [{ given: 'a photo', when: 'I send it', then: 'it is checked' }, { text: 'Works offline' }, {}],
  },
});
const all = (n: AdfNode): AdfNode[] => [n, ...(n.content ?? []).flatMap(all)];

describe('an approved item in Jira', () => {
  it('has headings, lists, bold Given, when, then, and the link back', () => {
    const c = jiraContent(story, LINK);
    expect(c.description).toMatchObject({ version: 1, type: 'doc' });
    expect(c.description.content.map((n) => n.type)).toEqual(['paragraph', 'heading', 'paragraph', 'heading', 'bulletList', 'paragraph']);
    expect(c.description.content[4]!.content).toHaveLength(2);
    const nodes = c.description.content.flatMap(all);
    expect(nodes.filter((n) => n.marks?.some((m) => m.type === 'strong')).map((n) => n.text)).toEqual(['Given', 'when', 'then']);
    expect(nodes.at(-1)!.marks).toEqual([{ type: 'em' }, { type: 'link', attrs: { href: LINK } }]);
    expect(c.priority).toBe(2);
    expect(adfText(c.description)).toBe(
      [
        'As a new customer, I want to upload my ID for $& <b>free</b> so that my account opens.',
        'Description',
        'First line',
        'Second line',
        'After a gap',
        'Acceptance criteria',
        '- Given a photo when I send it then it is checked',
        '- Works offline',
        'From the Delivery Platform: US-0003 version 2, approved. Change it there: edits made here to this text come back as a proposal.',
      ].join('\n'),
    );
  });

  it('never holds an empty text or an empty list, which Jira refuses', () => {
    for (const data of [{}, { description: '  ', acceptance_criteria: [] }, { acceptance_criteria: [{}, { given: '' }] }, story.data]) {
      const nodes = jiraContent(item({ data }), LINK).description.content.flatMap(all);
      expect(nodes.filter((n) => n.type === 'text' && !n.text)).toEqual([]);
      expect(nodes.filter((n) => n.type === 'bulletList' && !n.content?.length)).toEqual([]);
    }
  });

  it('is in French for a French item', () => {
    const text = adfText(jiraContent({ ...story, language: 'fr' }, LINK).description);
    expect(text).toContain('En tant que new customer, je veux');
    expect(text).toContain('Étant donné a photo quand I send it alors it is checked');
    expect(text).toContain('Depuis la Delivery Platform : US-0003 version 2, approuvée.');
  });

  it("puts a Feature's acceptance conditions in the description", () => {
    const text = adfText(jiraContent(item({ stage: 'feature', data: { user_value: 'Faster', acceptance_conditions: ['Under 2 minutes'] } }), LINK).description);
    expect(text).toContain('- Under 2 minutes');
  });

  it('makes labels Jira accepts: no spaces, no doubles, the Epic when it has no issue', () => {
    expect(jiraContent(story, LINK, 'EP-0001').labels).toEqual(['dp-0b0c1d2e', 'US-0003', 'EP-0001', 'mobile-app', 'KYC']);
    expect(jiraContent(item({ tags: ['US-0003', ' '] }), LINK).labels).toEqual(['dp-0b0c1d2e', 'US-0003']);
  });

  it('keeps the title on one line of at most 255 characters', () => {
    expect(jiraContent(item({ title: `Two\nlines ${'x'.repeat(300)}` }), LINK).summary).toMatch(/^Two lines x{245}$/);
  });
});

describe('telling a real edit from formatting', () => {
  const sent = jiraContent(story, LINK).description;

  it('ignores ids and formatting that Jira adds', () => {
    const now = JSON.parse(JSON.stringify(sent)) as typeof sent;
    now.content[2]!.attrs = { localId: 'abc' };
    now.content[1]!.content![0]!.marks = [{ type: 'underline' }];
    expect(sameText(sent, now)).toBe(true);
  });

  it('sees changed words, a mention, a table or a picture', () => {
    const add = (n: AdfNode) => ({ ...sent, content: [...sent.content, n] });
    const p = (n: AdfNode): AdfNode => ({ type: 'paragraph', content: [n] });
    expect(sameText(sent, add(p({ type: 'text', text: 'new' })))).toBe(false);
    expect(sameText(sent, add(p({ type: 'mention', attrs: { id: '1', text: '@Sam' } })))).toBe(false);
    expect(sameText(sent, add({ type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id: 'f1' } }] }))).toBe(false);
    const cell = (text: string): AdfNode => ({ type: 'tableCell', content: [p({ type: 'text', text })] });
    expect(adfText({ type: 'table', content: [{ type: 'tableRow', content: [cell('a'), cell('b')] }] })).toBe('a | b |');
    expect(sameText(sent, null)).toBe(false);
  });
});
