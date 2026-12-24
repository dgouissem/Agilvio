/**
 * Atlassian Document Format: how Jira Cloud stores rich text. Only the
 * nodes the platform writes have a builder; reading back accepts any node,
 * because people edit the text in Jira.
 */
export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: AdfMark[];
  content?: AdfNode[];
}
export interface AdfDoc {
  version: 1;
  type: 'doc';
  content: AdfNode[];
}

export const STRONG: AdfMark = { type: 'strong' };
export const EM: AdfMark = { type: 'em' };
export const linkTo = (href: string): AdfMark => ({ type: 'link', attrs: { href } });

/** Text as inline nodes: new lines become line breaks. Jira refuses a document with an empty text node, so none is made. */
export function inline(text: string, marks: AdfMark[] = []): AdfNode[] {
  return text.split(/\r?\n/).flatMap((line, i) => [
    ...(i ? [{ type: 'hardBreak' }] : []),
    ...(line ? [{ type: 'text', text: line, ...(marks.length ? { marks } : {}) }] : []),
  ]);
}

export const paragraph = (content: AdfNode[]): AdfNode => ({ type: 'paragraph', content });
export const heading = (level: 1 | 2 | 3 | 4 | 5 | 6, text: string): AdfNode => ({ type: 'heading', attrs: { level }, content: inline(text) });
export const bulletList = (items: AdfNode[][]): AdfNode => ({ type: 'bulletList', content: items.map((item) => ({ type: 'listItem', content: [paragraph(item)] })) });
export const doc = (content: AdfNode[]): AdfDoc => ({ version: 1, type: 'doc', content });

/** Nodes that start their own line. */
const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'panel', 'rule', 'tableRow', 'taskItem', 'decisionItem', 'expand', 'nestedExpand', 'mediaSingle', 'mediaGroup', 'blockCard', 'embedCard']);
const attr = (node: AdfNode, key: string) => (node.attrs?.[key] === undefined || node.attrs[key] === null ? '' : String(node.attrs[key]));

function textOf(node: AdfNode): string {
  switch (node.type) {
    case 'text':
      return node.text ?? '';
    case 'hardBreak':
      return '\n';
    case 'mention':
    case 'status':
      return attr(node, 'text');
    case 'emoji':
      return attr(node, 'text') || attr(node, 'shortName');
    case 'date':
      return attr(node, 'timestamp');
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard':
      return ` ${attr(node, 'url')} `;
    case 'media':
    case 'mediaInline':
      // A picture added in Jira counts as an edit, even without words.
      return `[${attr(node, 'type') || 'media'} ${attr(node, 'id')}]`;
  }
  const inside = (node.content ?? []).map(textOf).join('');
  if (node.type === 'listItem') return `\n- ${inside.trimStart()}\n`;
  if (node.type === 'tableCell' || node.type === 'tableHeader') return ` ${inside.trim().replace(/\n+/g, ' ')} |`;
  return BLOCKS.has(node.type) ? `\n${inside}\n` : inside;
}

/** The words of a document, without its formatting; also takes the plain string or nothing that a field may hold. */
export function adfText(value: unknown): string {
  if (typeof value !== 'string' && (typeof value !== 'object' || value === null)) return '';
  return (typeof value === 'string' ? value : textOf(value as AdfNode))
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** The same words, whatever Jira did to spacing, ids or formatting. */
export const sameText = (sent: unknown, now: unknown) => adfText(sent) === adfText(now);
