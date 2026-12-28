import { wordsOf, type DocumentWords } from '../i18n/documents/index.js';
import { inLanguage, LANGUAGES, type ByLanguage, type Language } from '../i18n/languages.js';
import type { Email } from './mailer.js';

export const NOTIFICATION_KINDS = [
  'mention',
  'review_requested',
  'review_invited',
  'review_reminder',
  'item_approved',
  'item_changes_requested',
  'item_rejected',
  'ado_edit',
  'requirement_uncovered',
  'criterion_changed',
  'tool_approval_needed',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface EmailFacts {
  kind: NotificationKind;
  lang: Language;
  /** The company's product name (US-114), never the brand. */
  productName: string;
  actor: string;
  code: string;
  title: string;
  /** Link to the item (or to Company settings, for a connection), and to the email settings page. */
  link: string;
  settingsLink: string;
  /** The comment, for mentions. */
  excerpt?: string | null;
  /** The project tool's name, for edits made there. */
  tool?: string | null;
  /** When the review is due, for requests and reminders. */
  dueAt?: Date | null;
}

type Text = { subject: string; lines: string[] };

/** The emails of a language whose texts are sentences with {{places}}. */
function emailTexts(words: DocumentWords['email']) {
  const make = (kind: NotificationKind) => (f: EmailFacts, due: string): Text => {
    const facts: Record<string, string> = { actor: f.actor, code: f.code, title: f.title, tool: f.tool ?? '', due };
    const fill = (text: string) => text.replace(/{{(\w+)}}/g, (_, name: string) => facts[name] ?? '');
    const { subject, body } = words.kinds[kind];
    const lines = [fill(body)];
    if (kind === 'mention' && f.excerpt) lines.push(`"${f.excerpt}"`);
    if (kind === 'review_requested' && due) lines.push(fill(words.decideBy));
    if (kind === 'review_reminder' && due) lines.push(fill(words.wasDue));
    return { subject: fill(subject), lines };
  };
  return Object.fromEntries(NOTIFICATION_KINDS.map((kind) => [kind, make(kind)])) as Record<NotificationKind, ReturnType<typeof make>>;
}

const TEXTS: ByLanguage<Record<NotificationKind, (f: EmailFacts, due: string) => Text>> = {
  en: {
    mention: (f) => ({
      subject: `${f.actor} mentioned you on ${f.code}`,
      lines: [`${f.actor} mentioned you in a comment on ${f.code} "${f.title}":`, ...(f.excerpt ? [`"${f.excerpt}"`] : [])],
    }),
    review_requested: (f, due) => ({
      subject: `${f.actor} asks you to approve ${f.code}`,
      lines: [`${f.actor} submitted ${f.code} "${f.title}" and you are asked to approve it.`, ...(due ? [`Please decide by ${due}.`] : [])],
    }),
    review_invited: (f) => ({
      subject: `${f.actor} invites you to review ${f.code}`,
      lines: [`${f.actor} would like your comments on ${f.code} "${f.title}". You are not asked to approve it.`],
    }),
    review_reminder: (f, due) => ({
      subject: `Reminder: ${f.code} is waiting for your approval`,
      lines: [`${f.code} "${f.title}" is still waiting for your decision.`, ...(due ? [`It was due on ${due}.`] : [])],
    }),
    item_approved: (f) => ({ subject: `${f.actor} approved ${f.code}`, lines: [`${f.code} "${f.title}" is approved.`] }),
    item_changes_requested: (f) => ({
      subject: `${f.actor} requested changes on ${f.code}`,
      lines: [`${f.actor} requested changes on ${f.code} "${f.title}". The reason is on the item.`],
    }),
    item_rejected: (f) => ({ subject: `${f.actor} rejected ${f.code}`, lines: [`${f.actor} rejected ${f.code} "${f.title}". The reason is on the item.`] }),
    ado_edit: (f) => ({
      subject: `${f.code} was changed in ${f.tool ?? 'the project tool'}`,
      lines: [`Someone changed approved text of ${f.code} "${f.title}" in ${f.tool ?? 'the project tool'}. Open the item to start a new version from it or keep the approved text.`],
    }),
    requirement_uncovered: (f) => ({
      subject: `${f.code} misses a new requirement`,
      lines: [`A newly approved functional specification adds a requirement that no component of ${f.code} "${f.title}" covers yet. Open it to see which.`],
    }),
    criterion_changed: (f) => ({
      subject: `${f.code} has test cases to review`,
      lines: [`A newly approved user story changes an acceptance criterion that test cases of ${f.code} "${f.title}" check. Open it to see which cases to review.`],
    }),
    tool_approval_needed: (f) => ({
      subject: `The ${f.tool} connection needs a new approval`,
      lines: [`${f.tool} no longer accepts the approval your company gave. Nothing is lost: what waits to be sent goes out once a company admin approves the connection again in Company settings.`],
    }),
  },
  fr: {
    mention: (f) => ({
      subject: `${f.actor} vous a mentionné sur ${f.code}`,
      lines: [`${f.actor} vous a mentionné dans un commentaire sur ${f.code} « ${f.title} » :`, ...(f.excerpt ? [`« ${f.excerpt} »`] : [])],
    }),
    review_requested: (f, due) => ({
      subject: `${f.actor} vous demande d'approuver ${f.code}`,
      lines: [`${f.actor} a soumis ${f.code} « ${f.title} » et votre approbation est demandée.`, ...(due ? [`Merci de décider avant le ${due}.`] : [])],
    }),
    review_invited: (f) => ({
      subject: `${f.actor} vous invite à relire ${f.code}`,
      lines: [`${f.actor} souhaite avoir vos commentaires sur ${f.code} « ${f.title} ». Votre approbation n'est pas demandée.`],
    }),
    review_reminder: (f, due) => ({
      subject: `Rappel : ${f.code} attend votre approbation`,
      lines: [`${f.code} « ${f.title} » attend toujours votre décision.`, ...(due ? [`L'échéance était le ${due}.`] : [])],
    }),
    item_approved: (f) => ({ subject: `${f.actor} a approuvé ${f.code}`, lines: [`${f.code} « ${f.title} » est approuvé.`] }),
    item_changes_requested: (f) => ({
      subject: `${f.actor} a demandé des modifications sur ${f.code}`,
      lines: [`${f.actor} a demandé des modifications sur ${f.code} « ${f.title} ». Le motif figure sur l'élément.`],
    }),
    item_rejected: (f) => ({
      subject: `${f.actor} a rejeté ${f.code}`,
      lines: [`${f.actor} a rejeté ${f.code} « ${f.title} ». Le motif figure sur l'élément.`],
    }),
    ado_edit: (f) => ({
      subject: `${f.code} a été modifié dans ${f.tool ?? "l'outil du projet"}`,
      lines: [`Quelqu'un a modifié le texte approuvé de ${f.code} « ${f.title} » dans ${f.tool ?? "l'outil du projet"}. Ouvrez l'élément pour en faire une nouvelle version ou garder le texte approuvé.`],
    }),
    requirement_uncovered: (f) => ({
      subject: `${f.code} ne couvre pas une nouvelle exigence`,
      lines: [`Une spécification fonctionnelle nouvellement approuvée ajoute une exigence qu'aucun composant de ${f.code} « ${f.title} » ne couvre encore. Ouvrez-la pour voir laquelle.`],
    }),
    criterion_changed: (f) => ({
      subject: `${f.code} a des cas de test à revoir`,
      lines: [`Une user story nouvellement approuvée modifie un critère d'acceptation que des cas de test de ${f.code} « ${f.title} » vérifient. Ouvrez-la pour voir quels cas revoir.`],
    }),
    tool_approval_needed: (f) => ({
      subject: `La connexion à ${f.tool} doit être approuvée à nouveau`,
      lines: [`${f.tool} n'accepte plus l'approbation donnée par votre entreprise. Rien n'est perdu : ce qui attend d'être envoyé partira dès qu'un administrateur de l'entreprise aura approuvé à nouveau la connexion dans les paramètres de l'entreprise.`],
    }),
  },
  ...wordsOf((w) => emailTexts(w.email)),
};

const COMMON: ByLanguage<{ open: string; footer: (product: string) => string; settings: string }> = {
  en: {
    open: 'Open it',
    footer: (product) => `You receive this email from ${product}.`,
    settings: 'Choose which emails you get',
  },
  fr: {
    open: "L'ouvrir",
    footer: (product) => `Vous recevez cet e-mail de ${product}.`,
    settings: 'Choisir les e-mails que vous recevez',
  },
  ...wordsOf(({ email: e }) => ({ open: e.open, settings: e.settings, footer: (product: string) => e.footer.replace('{{product}}', () => product) })),
};

/** One notification as an email in the reader's language (US-315). */
export function renderEmail(facts: EmailFacts, to: string): Email {
  const due = facts.dueAt
    ? new Intl.DateTimeFormat(LANGUAGES[facts.lang].locale, { dateStyle: 'long', timeZone: 'Europe/Paris' }).format(facts.dueAt)
    : '';
  const { subject, lines } = inLanguage(TEXTS, facts.lang)[facts.kind](facts, due);
  const common = inLanguage(COMMON, facts.lang);
  const text = [...lines, '', `${common.open}: ${facts.link}`, '', '--', common.footer(facts.productName), `${common.settings}: ${facts.settingsLink}`].join('\n');
  const html = [
    ...lines.map((l) => `<p>${escape(l)}</p>`),
    `<p><a href="${escape(facts.link)}">${escape(common.open)}</a></p>`,
    `<hr><p style="color:#666;font-size:12px">${escape(common.footer(facts.productName))}<br><a href="${escape(facts.settingsLink)}">${escape(common.settings)}</a></p>`,
  ].join('\n');
  return { to, subject: `[${facts.productName}] ${subject}`, text, html };
}

function escape(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
