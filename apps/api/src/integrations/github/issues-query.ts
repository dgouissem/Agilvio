import { GitHubError, type GitHubIssue, type GitHubPullInfo } from './github-client.js';

/** Issues in one question: GitHub allows more, but a big answer may be cut off by its time limit. */
export const ISSUES_AT_ONCE = 50;

const PERSON = '{ login ... on User { name } }';
const LINKED_PULLS = 'closedByPullRequestsReferences(first: 50, includeClosedPrs: true) { nodes { number title url state headRefName headRefOid repository { databaseId nameWithOwner } } }';
const BOARD = 'projectItems(first: 50) { nodes { project { number } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } } } }';

/** Asked with GraphQL: with REST, each issue would take several calls for its parent, board status and pull requests. */
export function issuesQuery(repo: string, numbers: number[], want: { board: boolean; pulls: boolean }) {
  const [owner, name] = repo.split('/');
  const issues = numbers.map((n) => `i${n}: issue(number: ${n}) { ...facts }`).join(' ');
  return {
    query: `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { databaseId ${issues} } }
fragment facts on Issue {
  number fullDatabaseId title body state updatedAt
  issueType { name }
  labels(first: 100) { nodes { name } }
  assignees(first: 10) { nodes { login name } }
  parent { number repository { nameWithOwner } }
  lastEditedAt editor ${PERSON}
  renamed: timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) { nodes { ... on RenamedTitleEvent { createdAt actor ${PERSON} } } }
  ${want.board ? BOARD : ''}
  ${want.pulls ? LINKED_PULLS : ''}
}`,
    variables: { owner, name },
  };
}

type Nodes<T> = { nodes: (T | null)[] | null } | null;
type Person = { login: string; name?: string | null } | null;
interface IssueAnswer {
  number: number;
  fullDatabaseId: string;
  title: string;
  body: string;
  state: 'OPEN' | 'CLOSED';
  updatedAt: string;
  issueType: { name: string } | null;
  labels: Nodes<{ name: string }>;
  assignees: Nodes<{ login: string; name: string | null }>;
  parent: { number: number; repository: { nameWithOwner: string } } | null;
  lastEditedAt: string | null;
  editor: Person;
  renamed: Nodes<{ createdAt: string; actor: Person }>;
  projectItems?: Nodes<{ project: { number: number }; fieldValueByName: { name?: string } | null }>;
  closedByPullRequestsReferences?: Nodes<{ number: number; title: string; url: string; state: string; headRefName: string; headRefOid: string; repository: { databaseId: number; nameWithOwner: string } }>;
}
export interface GraphQlAnswer {
  data?: { repository: ({ databaseId: number } & Record<string, unknown>) | null } | null;
  errors?: { type?: string; message?: string; path?: (string | number)[] }[];
}

const nodes = <T>(c: Nodes<T> | undefined) => (c?.nodes ?? []).filter((n): n is NonNullable<typeof n> => n !== null) as T[];
/** Some people have their email address as their name: only what is before the @ is kept. */
const nameOf = (p: Person) => p?.name?.replace(/@.*$/, '').trim() || p?.login || null;

/** The issues that exist; a number that is no issue (any more) is left out. */
export function readIssues(repo: string, numbers: number[], answer: GraphQlAnswer): GitHubIssue[] {
  for (const e of answer.errors ?? []) {
    // Deleted, moved to another repository, or a pull request.
    if (e.type === 'NOT_FOUND' && e.path?.[0] === 'repository' && e.path.length === 2) continue;
    // The boards are optional: without the permission the issue itself still counts.
    if (e.type === 'FORBIDDEN' && e.path?.includes('projectItems')) continue;
    if (e.type === 'RATE_LIMITED') throw new GitHubError('GITHUB_BUSY', 'GitHub asked to wait.', 429, 300);
    if (e.type === 'NOT_FOUND') throw new GitHubError('GITHUB_NOT_FOUND', 'Not found on GitHub (or the app cannot see it).', 404);
    if (e.type === 'FORBIDDEN') throw new GitHubError('GITHUB_NO_ACCESS', 'The app has no access to this.', 403);
    throw new GitHubError('GITHUB_ERROR', `GitHub could not answer: ${String(e.message ?? '').slice(0, 300)}`);
  }
  const found = answer.data?.repository;
  // Never to be read as "all these issues are gone".
  if (!found) throw new GitHubError('GITHUB_ERROR', 'GitHub gave no answer about the repository.');
  return numbers.flatMap((n) => {
    const i = found[`i${n}`] as IssueAnswer | null | undefined;
    return i ? [toIssue(repo, found.databaseId, i)] : [];
  });
}

function toIssue(repo: string, repositoryId: number, i: IssueAnswer): GitHubIssue {
  const [renamed] = nodes(i.renamed);
  const edits = [i.lastEditedAt ? { at: i.lastEditedAt, by: i.editor } : null, renamed ? { at: renamed.createdAt, by: renamed.actor } : null].filter((e) => e !== null);
  return {
    id: Number(i.fullDatabaseId),
    number: i.number,
    repositoryId,
    title: i.title,
    body: i.body,
    open: i.state === 'OPEN',
    updatedAt: new Date(i.updatedAt),
    changedBy: nameOf(edits.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]?.by ?? null),
    type: i.issueType?.name ?? null,
    labels: nodes(i.labels).map((l) => l.name),
    assignees: nodes(i.assignees).map((a) => nameOf(a)!),
    parent: i.parent?.repository.nameWithOwner.toLowerCase() === repo.toLowerCase() ? i.parent.number : null,
    boards: nodes(i.projectItems).map((p) => ({ number: p.project.number, status: p.fieldValueByName?.name ?? null })),
    pulls: nodes(i.closedByPullRequestsReferences).map((p) => ({
      repositoryId: p.repository.databaseId,
      pull: { number: p.number, url: p.url, state: p.state === 'OPEN' ? 'open' : 'closed', merged: p.state === 'MERGED', title: p.title.slice(0, 500), branch: p.headRefName, headSha: p.headRefOid } satisfies GitHubPullInfo,
    })),
  };
}
