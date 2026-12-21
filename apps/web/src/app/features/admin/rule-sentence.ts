import type { RuleStep, Stage } from '../../core/approvals.api';

/** The translate function of Transloco, or a stand-in in tests. */
export type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Who one step asks, in words: "Product Owner", "2 people with the role…", "Paula". */
export function whoText(t: Translate, step: Pick<RuleStep, 'role' | 'userId' | 'everyone' | 'minCount'>, people: Record<string, string>): string {
  if (step.userId) return people[step.userId] ?? t('rulesEditor.sentence.someone');
  const role = t(`roles.${step.role}.name`);
  if (step.everyone) return t('rulesEditor.sentence.everyone', { role });
  return step.minCount > 1 ? t('rulesEditor.sentence.count', { role, count: step.minCount }) : role;
}

function standInText(t: Translate, step: RuleStep, people: Record<string, string>): string | null {
  if (step.standInUserId) return people[step.standInUserId] ?? t('rulesEditor.sentence.someone');
  return step.standInRole ? t(`roles.${step.standInRole}.name`) : null;
}

/**
 * A stage's rules as plain sentences, in the user's language (US-306), e.g.
 * "Feature: approved by Product Owner. If Product Owner wrote it, Sponsor
 * approves instead. Then: Tech Lead."
 */
export function ruleSentence(t: Translate, stage: Stage, steps: readonly RuleStep[], people: Record<string, string>): string {
  if (!steps.length) return t('rulesEditor.sentence.none', { stage: t(`items.stages.${stage}`) });
  return steps
    .map((step, i) => {
      const who = whoText(t, step, people);
      const first =
        i === 0
          ? t('rulesEditor.sentence.first', { stage: t(`items.stages.${stage}`), who })
          : t(step.afterPrevious ? 'rulesEditor.sentence.after' : 'rulesEditor.sentence.parallel', { who });
      const standIn = standInText(t, step, people);
      return standIn ? `${first} ${t('rulesEditor.sentence.standIn', { who, standIn })}` : first;
    })
    .join(' ');
}
