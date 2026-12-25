/** What an issue can be marked as, by the issue types that fit it and the label used where there is none. */
export const KINDS = {
  epic: { label: 'epic', types: ['epic', 'épopée'] },
  feature: { label: 'feature', types: ['feature', 'fonctionnalité'] },
  user_story: { label: 'user story', types: ['user story', 'story', 'histoire', 'récit utilisateur'] },
  task: { label: 'task', types: ['task', 'tâche'] },
  bug: { label: 'bug', types: ['bug', 'bogue', 'anomalie', 'defect'] },
} as const;

const LABEL = ' (label)';
/** The name a mapping keeps for a label standing in for an issue type. */
export const asLabel = (label: string) => `${label}${LABEL}`;
/** The label a mapped type stands for; null: it is one of the organisation's issue types. */
export const labelOf = (type: string) => (type.endsWith(LABEL) ? type.slice(0, -LABEL.length) : null);

export const KIND_LABELS: readonly string[] = Object.values(KINDS).map((k) => k.label);
