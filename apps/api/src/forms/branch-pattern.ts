/**
 * The company's branch name pattern (US-1103), such as "feature/{code}-*":
 * "{code}" stands for the story code and "*" for one or more lowercase
 * words or digits joined by dashes. It is plain text, not a regular
 * expression, so an admin cannot write one that hangs the checks.
 */
export const DEFAULT_BRANCH_PATTERN = 'feature/{code}-*';

const ALLOWED = /^(?:[A-Za-z0-9/_.-]|\*|\{code\})+$/;

export function validBranchPattern(pattern: string) {
  return pattern.length >= 1 && pattern.length <= 100 && ALLOWED.test(pattern);
}

/** The pattern as a test for one story's branch names. */
export function branchRegex(pattern: string, storyCode: string | undefined): RegExp | undefined {
  if (!validBranchPattern(pattern)) return undefined;
  const parts = pattern.split(/(\{code\}|\*)/).filter(Boolean);
  const source = parts
    .map((p) => {
      if (p === '*') return '[a-z0-9]+(?:-[a-z0-9]+)*';
      if (p === '{code}') return storyCode ? escape(storyCode) : '[A-Z]+-\\d+';
      return escape(p);
    })
    .join('');
  return new RegExp(`^${source}$`);
}

/** A first branch name for a new plan: the pattern filled from the story. */
export function suggestBranch(pattern: string, storyCode: string, storyTitle: string) {
  const words =
    storyTitle
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'work';
  const usable = validBranchPattern(pattern) ? pattern : DEFAULT_BRANCH_PATTERN;
  return usable.replaceAll('{code}', storyCode).replaceAll('*', words);
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}
