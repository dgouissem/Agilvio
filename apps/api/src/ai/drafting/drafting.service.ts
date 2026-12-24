import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { PermissionService } from '../../access/permission.service.js';
import { STAGES, type Stage } from '../../access/permissions.js';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb } from '../../db/tenant-db.service.js';
import { approvedData, criteriaOf } from '../../forms/derived-options.js';
import { formVersion } from '../../forms/registry.js';
import type { FormDefinition } from '../../forms/types.js';
import { Prisma } from '../../generated/prisma/client.js';
import { FROM_PARENT, parentIds } from '../../items/parents.js';
import { AiService, parse, type AiItemMaterial, type AiResult, type AiSource } from '../ai.service.js';
import { KNOWLEDGE } from '../generated/knowledge.js';
import { fieldText, stageText, type Knowledge } from '../knowledge.js';
import { draftableFields, fieldsText, improvableField, itemText, mergeRows, readDraftAnswer, shapeFor, translatableFields, valueText, type DraftableField } from './fields.js';
import { readStyle, styleInput, styleText } from './style.js';

export type Lang = 'en' | 'fr';
export const LANGUAGE_NAME: Record<Lang, string> = { en: 'English', fr: 'French' };
export const lang = (l: string): Lang => (l === 'fr' ? 'fr' : 'en');

/** Versions a person can still change (as on the item page). */
const EDITABLE = new Set(['draft', 'changes_requested']);
/** Approved parents and grandparents an AI draft may read. */
const MAX_SOURCES = 12;

/** US-1307: the stages whose approved items of the same Feature a new-stage draft also reads. */
const RELATED: Partial<Record<Stage, Stage[]>> = {
  ux_ui_design: ['user_story'],
  technical_spec: ['functional_spec', 'user_story'],
  development_preparation: ['technical_spec'],
  test_strategy: ['user_story', 'technical_spec'],
  // Release 4 (US-1707): what was specified for the record, what is tested for the run.
  implementation: ['technical_spec'],
  qa_validation: ['user_story'],
};

export const IMPROVE_MODES = ['clearer', 'shorter', 'more_precise'] as const;
const GOAL: Record<(typeof IMPROVE_MODES)[number], string> = {
  clearer: 'clearer: easy to understand on first reading, in plain words',
  shorter: 'shorter: about half as long, keeping everything that matters',
  more_precise: 'more precise: concrete and checkable, without vague words such as "fast", "easy" or "etc."',
};

const explainInput = z.object({
  stage: z.enum(STAGES),
  field: z.string().max(60).optional(),
  question: z.string().trim().max(500).optional(),
  language: z.enum(['en', 'fr']),
});
const draftInput = z.object({
  /** One field, or several; left out: every draftable field that is still empty. */
  fields: z.array(z.string().max(60)).max(50).optional(),
  /** "Ask again": the open suggestion this one replaces. */
  replaces: z.uuid().optional(),
});
const improveInput = z.object({
  field: z.string().max(60),
  /** The text on screen, which may be newer than the last autosave. */
  text: z.string().trim().min(1).max(20_000),
  mode: z.enum(IMPROVE_MODES),
  replaces: z.uuid().optional(),
});
const decisionInput = z.object({
  decision: z.enum(['accept', 'reject']),
  /** For accept: the fields taken; left out, all of them. */
  fields: z.array(z.string().max(60)).max(50).optional(),
  /** For accept: values the person changed before accepting. */
  values: z.record(z.string(), z.unknown()).optional(),
  /** For accepting proposed test cases: the rows taken, by position (US-1309). */
  rows: z.array(z.number().int().min(0).max(99)).max(100).optional(),
});
const testCasesInput = z.object({
  /** One story's criteria, by code; left out: every story of the Feature. */
  story: z.string().trim().max(40).optional(),
  replaces: z.uuid().optional(),
});
const MAX_CASES = 20;
const CASE_KINDS = ['functional', 'negative', 'edge'];
const PRIORITIES = ['1', '2', '3', '4'];

const SUGGESTION_SELECT = {
  id: true,
  kind: true,
  mode: true,
  aiRequestId: true,
  versionNumber: true,
  contentLanguage: true,
  fieldKeys: true,
  original: true,
  proposed: true,
  openQuestions: true,
  sources: true,
  status: true,
  acceptedFields: true,
  edited: true,
  createdAt: true,
} as const;

export interface Editable {
  item: { id: string; code: string; title: string; stage: Stage; ownerId: string };
  version: { number: number; status: string; contentLanguage: string; data: Record<string, unknown> };
  form: FormDefinition;
  knowledge: Knowledge[string];
}

/**
 * Drafting help (F5.2): explain a stage or field (US-505), draft from the
 * approved parents (US-506), improve a text (US-507) and the suggestion
 * panel's choices (US-508), in the company's style (US-509).
 *
 * The AI only proposes. A suggestion is stored; the person accepts all or
 * part of it and their own draft save writes it, like any typing.
 */
@Injectable()
export class AiDraftingService {
  constructor(
    private readonly ai: AiService,
    private readonly db: TenantDb,
    private readonly permissions: PermissionService,
    private readonly audit: AuditService,
  ) {}

  /** Whether AI help is offered in this project now, and why not. */
  async availability(ctx: TenantContext, projectId: string) {
    await this.permissions.assertProject(ctx, projectId, 'view', undefined);
    let reason: string | null = null;
    try {
      await this.ai.assertAllowed(ctx, projectId);
    } catch (e) {
      if (!(e instanceof HttpException)) throw e;
      reason = (e.getResponse() as { code?: string }).code ?? 'AI_OFF';
    }
    const usage = await this.ai.usageFor(ctx);
    if (!reason && usage.paused) reason = 'AI_LIMIT_REACHED';
    return { available: reason === null, reason, usage };
  }

  async style(ctx: TenantContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const s = await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { aiStyle: true } });
      return readStyle(s.aiStyle);
    });
  }

  /** US-509: tenant admins set the tone, detail level and glossary. Audited. */
  async setStyle(ctx: TenantContext, raw: unknown) {
    const style = parse(styleInput, raw);
    await this.db.withTenant(ctx, async (tx) => {
      const before = readStyle((await tx.tenantSettings.findUniqueOrThrow({ where: { tenantId: ctx.tenantId }, select: { aiStyle: true } })).aiStyle);
      if (JSON.stringify(before) === JSON.stringify(style)) return;
      await tx.tenantSettings.update({ where: { tenantId: ctx.tenantId }, data: { aiStyle: style } });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'tenant.ai_style_changed',
        recordType: 'TenantSettings',
        recordId: ctx.tenantId,
        correlationId: ctx.correlationId,
        details: { tone: style.tone, detail: style.detail, glossaryTerms: style.glossary.length, glossaryTermsBefore: before.glossary.length },
      });
    });
    return style;
  }

  /** US-505: what a stage, or one of its fields, needs, in the person's language. */
  async explain(ctx: TenantContext, projectId: string, raw: unknown) {
    const input = parse(explainInput, raw);
    const knowledge = KNOWLEDGE[input.language][input.stage];
    const field = input.field ? knowledge.fields[input.field] : undefined;
    if (input.field && !field) throw new BadRequestException({ code: 'UNKNOWN_FIELD' });
    const result = await this.ai.run(ctx, {
      purpose: 'explain',
      promptId: 'explain-stage',
      projectId,
      stage: input.stage,
      sources: [{ kind: 'knowledge_centre', code: input.field ? `${input.stage}.${input.field}` : input.stage }],
      values: {
        style: styleText(await this.style(ctx)),
        language: LANGUAGE_NAME[input.language],
        stageTitle: knowledge.title,
        stageGuide: stageText(knowledge),
        fieldHelp: field ? `Field: ${fieldText(field)}` : '',
        question: input.question || '(none: explain what is needed)',
      },
    });
    refusedOrEmpty(result, result.text.trim());
    return { requestId: result.requestId, text: result.text.trim(), finish: result.finish, usage: result.usage };
  }

  /** US-506: a first draft of one field or the whole item, from its approved parents. */
  async draft(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(draftInput, raw);
    const editable = await this.loadEditable(ctx, projectId, itemId);
    const { item, version, form, knowledge } = editable;
    const all = draftableFields(form);
    let fields: DraftableField[];
    if (input.fields) {
      const unknown = input.fields.filter((k) => !all.some((f) => f.key === k));
      if (unknown.length) throw new BadRequestException({ code: 'NOT_DRAFTABLE', fields: unknown });
      fields = all.filter((f) => input.fields!.includes(f.key));
    } else {
      fields = all.filter((f) => !valueText(version.data[f.key]));
    }
    if (!fields.length) throw new ConflictException({ code: 'NOTHING_TO_DRAFT' });
    return this.runDraft(ctx, projectId, editable, fields, { kind: 'draft', promptId: 'draft-item', replaces: input.replaces });
  }

  /**
   * US-511: more acceptance criteria (Given / When / Then), dependencies and
   * open questions. The suggestion adds to what is there; nothing is added
   * until the person accepts it.
   */
  async complete(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(z.object({ replaces: z.uuid().optional() }), raw);
    const editable = await this.loadEditable(ctx, projectId, itemId);
    const keys = COMPLETION_FIELDS[editable.item.stage];
    const fields = draftableFields(editable.form).filter((f) => keys.includes(f.key));
    return this.runDraft(ctx, projectId, editable, fields, { kind: 'complete', promptId: 'suggest-completion', replaces: input.replaces });
  }

  /**
   * US-1309: test cases for the acceptance criteria of the Feature's
   * approved stories (or one of them), as a suggestion. Each case names its
   * criterion by the code the form offers ("US-0001/AC-2"); a case for a
   * criterion that isn't offered is dropped. Nothing is added until the
   * person accepts, row by row.
   */
  async proposeTestCases(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(testCasesInput, raw ?? {});
    const editable = await this.loadEditable(ctx, projectId, itemId);
    const { item, version, knowledge } = editable;
    if (item.stage !== 'test_strategy') throw new ConflictException({ code: 'NOT_A_TEST_STRATEGY' });
    const parents = await this.approvedParents(ctx, projectId, item.stage, version.data);
    if (!parents.length) throw new ConflictException({ code: 'NO_APPROVED_PARENT' });
    const related = await this.relatedMaterial(ctx, projectId, item.stage, version.data, parents);
    const stories = related.filter((m) => m.stage === 'user_story' && (!input.story || m.code === input.story));
    if (input.story && !stories.length) throw new ConflictException({ code: 'STORY_NOT_IN_FEATURE' });
    const criteria = new Map<string, string>(stories.flatMap((s) => criteriaOf(s.data).map((text, i): [string, string] => [`${s.code}/AC-${i + 1}`, text])));
    if (!criteria.size) throw new ConflictException({ code: 'NO_CRITERIA' });
    const material = [...parents, ...related.filter((m) => m.stage !== 'user_story' || stories.includes(m))];
    const language = lang(version.contentLanguage);
    const sources: AiSource[] = [...material.map((p) => p.source), { kind: 'item_draft', id: item.id, code: item.code, versionNumber: version.number }];
    const current = rowsOf(version.data.test_cases);
    const result = await this.ai.run(ctx, {
      purpose: 'propose_test_cases',
      promptId: 'propose-test-cases',
      projectId,
      itemId: item.id,
      stage: item.stage,
      sources,
      values: {
        style: styleText(await this.style(ctx)),
        language: LANGUAGE_NAME[language],
        stageTitle: knowledge.title,
        stageNotes: this.ai.stageNotes(item.stage),
        sources: material.map((p) => this.materialText(p, language)).join('\n\n'),
        criteria: [...criteria].map(([code, text]) => `- ${code}: ${text}`).join('\n'),
        current: current.length
          ? current.map((r) => `- ${[r.id, r.criterion ? `[${String(r.criterion)}]` : '', r.title].filter(Boolean).join(' ')}`).join('\n')
          : '(none yet)',
      },
    });
    const answer = jsonOf(result.text);
    const cases = (Array.isArray(answer.cases) ? answer.cases : [])
      .flatMap((c): Record<string, unknown>[] => {
        const x = c && typeof c === 'object' ? (c as Record<string, unknown>) : {};
        const criterion = typeof x.criterion === 'string' ? x.criterion.trim() : '';
        const title = clip(x.title, 300);
        const steps = clip(x.steps, 4000);
        const expected = clip(x.expected, 2000);
        if (!criteria.has(criterion) || !title || !steps || !expected) return [];
        const kind = typeof x.kind === 'string' && CASE_KINDS.includes(x.kind) ? x.kind : 'functional';
        const priority = PRIORITIES.includes(String(x.priority ?? '')) ? String(x.priority) : undefined;
        return [{ title, story: criterion.split('/')[0], criterion, kind, steps, expected, ...(priority ? { priority } : {}) }];
      })
      .slice(0, MAX_CASES);
    refusedOrEmpty(result, result.finish === 'refused' ? '' : cases.length ? 'ok' : '');
    const openQuestions = (Array.isArray(answer.openQuestions) ? answer.openQuestions : [])
      .filter((q): q is string => typeof q === 'string' && !!q.trim())
      .map((q) => q.trim().slice(0, 500))
      .slice(0, 10);
    return this.saveSuggestion(ctx, editable, projectId, result, {
      kind: 'test_cases',
      fieldKeys: ['test_cases'],
      original: { test_cases: current },
      proposed: { test_cases: cases },
      openQuestions,
      sources,
      replaces: input.replaces,
    });
  }

  private async runDraft(
    ctx: TenantContext,
    projectId: string,
    editable: Editable,
    fields: DraftableField[],
    how: { kind: 'draft' | 'complete'; promptId: string; replaces?: string },
  ) {
    const { item, version, form, knowledge } = editable;
    const parents = await this.approvedParents(ctx, projectId, item.stage, version.data);
    if (FROM_PARENT[item.stage] && !parents.length) throw new ConflictException({ code: 'NO_APPROVED_PARENT' });
    parents.push(...(await this.relatedMaterial(ctx, projectId, item.stage, version.data, parents)));
    const language = lang(version.contentLanguage);
    const sources: AiSource[] = [
      ...parents.map((p) => p.source),
      { kind: 'item_draft', id: item.id, code: item.code, versionNumber: version.number },
    ];
    const result = await this.ai.run(ctx, {
      purpose: how.kind,
      promptId: how.promptId,
      projectId,
      itemId: item.id,
      stage: item.stage,
      sources,
      values: {
        style: styleText(await this.style(ctx)),
        language: LANGUAGE_NAME[language],
        stageTitle: knowledge.title,
        stageNotes: this.ai.stageNotes(item.stage),
        shape: shapeFor(fields),
        sources: parents.length
          ? parents.map((p) => this.materialText(p, language)).join('\n\n')
          : '(no approved items: this stage starts from the current draft)',
        current: [`Title: ${item.title}`, itemText(version.data, form, knowledge.fields)].filter(Boolean).join('\n'),
        fields: fieldsText(fields, knowledge.fields),
      },
    });
    const answer = result.finish === 'refused' ? null : readDraftAnswer(result.text, fields);
    refusedOrEmpty(result, answer && (Object.keys(answer.values).length || answer.openQuestions.length) ? 'ok' : '');
    const original = Object.fromEntries(fields.flatMap((f) => (version.data[f.key] === undefined ? [] : [[f.key, version.data[f.key]]])));
    // Completion adds entries: the suggested value is what is there plus the new ones.
    const proposed = how.kind === 'complete' ? addEntries(original, answer!.values) : answer!.values;
    return this.saveSuggestion(ctx, editable, projectId, result, {
      kind: how.kind,
      fieldKeys: fields.map((f) => f.key),
      original,
      proposed,
      openQuestions: answer!.openQuestions,
      sources,
      replaces: how.replaces,
    });
  }

  /** US-507: the same text, clearer, shorter or more precise, shown next to the original. */
  async improve(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(improveInput, raw);
    const editable = await this.loadEditable(ctx, projectId, itemId);
    const { item, version, form, knowledge } = editable;
    const field = improvableField(form, input.field);
    if (!field) throw new BadRequestException({ code: 'NOT_IMPROVABLE' });
    const help = knowledge.fields[field.key];
    const sources: AiSource[] = [{ kind: 'item_draft', id: item.id, code: item.code, versionNumber: version.number }];
    const result = await this.ai.run(ctx, {
      purpose: 'improve',
      promptId: 'improve-text',
      projectId,
      itemId,
      stage: item.stage,
      sources,
      values: {
        style: styleText(await this.style(ctx)),
        goal: GOAL[input.mode],
        language: LANGUAGE_NAME[lang(version.contentLanguage)],
        fieldLabel: help?.label ?? field.key,
        fieldHelp: help?.help ?? '',
        text: input.text,
      },
    });
    const max = field.maxLength ?? (field.type === 'short_text' ? 120 : 20_000);
    const text = result.finish === 'refused' ? '' : result.text.trim().replace(/^"([\s\S]*)"$/, '$1').slice(0, max);
    refusedOrEmpty(result, text);
    return this.saveSuggestion(ctx, editable, projectId, result, {
      kind: 'improve',
      mode: input.mode,
      fieldKeys: [field.key],
      original: { [field.key]: input.text },
      proposed: { [field.key]: text },
      openQuestions: [],
      sources,
      replaces: input.replaces,
    });
  }

  /**
   * US-515: the item's text in the other language, as a suggestion. Anyone
   * who may read the item can see a translation; saving it is for the
   * people who may change the item (see decide). Glossary terms with no
   * approved translation are flagged for a person.
   */
  async translate(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(z.object({ to: z.enum(['en', 'fr']), replaces: z.uuid().optional() }), raw);
    const e = await this.loadItem(ctx, projectId, itemId, 'view');
    const from = lang(e.version.contentLanguage);
    if (from === input.to) throw new BadRequestException({ code: 'SAME_LANGUAGE' });
    const fields = translatableFields(e.form).filter((f) => valueText(e.version.data[f.key]));
    const style = await this.style(ctx);
    const content = fields
      .map((f) => {
        const v = e.version.data[f.key];
        // Tables are sent with their text columns only, row by row.
        const value = f.type === 'repeatable' && Array.isArray(v)
          ? v.map((row) => Object.fromEntries(f.textColumns.map((c) => [c.key, (row as Record<string, unknown>)[c.key] ?? ''])))
          : v;
        return `${e.knowledge.fields[f.key]?.label ?? f.key} [${f.key}]: ${JSON.stringify(value)}`;
      })
      .join('\n');
    const sources: AiSource[] = [{ kind: (e.version.status === 'approved' ? 'item_version' : 'item_draft'), id: e.item.id, code: e.item.code, versionNumber: e.version.number }];
    const shape = JSON.parse(shapeFor(fields)) as { fields: unknown };
    const result = await this.ai.run(ctx, {
      purpose: 'translate',
      promptId: 'translate-item',
      projectId,
      itemId,
      stage: e.item.stage,
      sources,
      values: {
        style: styleText(style),
        stageTitle: KNOWLEDGE[input.to][e.item.stage].title,
        from: LANGUAGE_NAME[from],
        to: LANGUAGE_NAME[input.to],
        shape: JSON.stringify({ title: '…', fields: shape.fields, unsureTerms: ['…'] }, null, 2),
        title: e.item.title,
        content: content || '(no text yet)',
      },
    });
    const answer = result.finish === 'refused' ? null : readDraftAnswer(result.text, fields);
    const parsedTitle = answer ? readTitle(result.text) : '';
    refusedOrEmpty(result, answer && (Object.keys(answer.values).length || parsedTitle) ? 'ok' : '');
    const proposed: Record<string, unknown> = {};
    for (const f of fields) {
      const v = answer!.values[f.key];
      if (v === undefined) continue;
      if (f.type === 'repeatable') {
        const merged = mergeRows(e.version.data[f.key], v);
        if (merged) proposed[f.key] = merged;
      } else if (f.type === 'list') {
        if (Array.isArray(v) && Array.isArray(e.version.data[f.key]) && v.length === (e.version.data[f.key] as unknown[]).length) proposed[f.key] = v;
      } else proposed[f.key] = v;
    }
    if (parsedTitle) proposed[TITLE_KEY] = parsedTitle.slice(0, 120);
    // Glossary terms in the text with no approved translation, and terms the AI kept as they were.
    const text = `${e.item.title}\n${content}`.toLowerCase();
    const flagged = [
      ...style.glossary.filter((g) => !g.translation && text.includes(g.term.toLowerCase())).map((g) => g.term),
      ...unsureTerms(result.text),
    ];
    const untranslated = fields.filter((f) => proposed[f.key] === undefined).map((f) => f.key);
    return this.saveSuggestion(ctx, e, projectId, result, {
      kind: 'translate',
      mode: input.to,
      fieldKeys: [TITLE_KEY, ...fields.map((f) => f.key)],
      original: { ...Object.fromEntries(fields.map((f) => [f.key, e.version.data[f.key]])), [TITLE_KEY]: e.item.title },
      proposed,
      openQuestions: [...new Set(flagged.map((t) => t.trim()).filter(Boolean))].slice(0, 30),
      sources,
      replaces: input.replaces,
      untranslated,
    });
  }

  /** The person's open suggestions on this item (the panel shows them again after a reload). */
  async openSuggestions(ctx: TenantContext, projectId: string, itemId: string) {
    await this.permissions.assertProject(ctx, projectId, 'view', undefined);
    return this.db.withTenant(ctx, async (tx) => {
      // An item of another project (or company) is "not found", not "no suggestions" (US-1311).
      if (!(await tx.item.findFirst({ where: { id: itemId, projectId }, select: { id: true } }))) throw new NotFoundException({ code: 'NOT_FOUND' });
      return tx.aiSuggestion.findMany({
        where: { projectId, itemId, createdById: ctx.userId, status: 'open' },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: SUGGESTION_SELECT,
      });
    });
  }

  /**
   * US-508: accept all or part (possibly edited) or reject. Every choice is
   * kept and audited. Accepting returns the values for the person's own
   * draft save; it does not write the item.
   */
  async decide(ctx: TenantContext, projectId: string, itemId: string, suggestionId: string, raw: unknown) {
    const input = parse(decisionInput, raw);
    await this.permissions.assertProject(ctx, projectId, 'view', undefined);
    const suggestion = await this.db.withTenant(ctx, (tx) =>
      tx.aiSuggestion.findFirst({ where: { id: suggestionId, projectId, itemId, createdById: ctx.userId }, select: SUGGESTION_SELECT }),
    );
    if (!suggestion) throw new NotFoundException({ code: 'NOT_FOUND' });
    if (suggestion.status !== 'open') throw new ConflictException({ code: 'ALREADY_DECIDED', status: suggestion.status });
    const proposed = suggestion.proposed as Record<string, unknown>;

    let status: 'accepted' | 'partly_accepted' | 'rejected' = 'rejected';
    let accepted: string[] = [];
    let applied: Record<string, unknown> | null = null;
    let edited = false;
    let code: string;
    let newVersion = false;
    let rowsTaken: number[] | undefined;
    if (input.decision === 'accept' && suggestion.kind === 'translate') {
      // A translation is taken whole (never half in one language), into the
      // open draft, or as a new draft version of an approved item (US-515).
      const e = await this.loadItem(ctx, projectId, itemId, 'editor');
      code = e.item.code;
      if (e.version.number !== suggestion.versionNumber) throw new ConflictException({ code: 'SUGGESTION_OUTDATED' });
      if (!EDITABLE.has(e.version.status)) {
        if (e.version.status !== 'approved') throw new ConflictException({ code: 'NOT_EDITABLE', status: e.version.status });
        // Only the owner may reopen an approved item (US-213).
        if (e.item.ownerId !== ctx.userId) throw new ForbiddenException({ code: 'OWNER_ONLY' });
        newVersion = true;
      }
      accepted = suggestion.fieldKeys.filter((k) => proposed[k] !== undefined);
      if (!accepted.length) throw new BadRequestException({ code: 'NOT_IN_SUGGESTION' });
      const defs = translatableFields(e.form).filter((f) => accepted.includes(f.key));
      const values = Object.fromEntries(defs.map((f) => [f.key, input.values?.[f.key] ?? proposed[f.key]]));
      const cleaned = readDraftAnswer(JSON.stringify({ fields: values }), defs)?.values ?? {};
      applied = {};
      for (const f of defs) {
        const v = f.type === 'repeatable' ? mergeRows(e.version.data[f.key], cleaned[f.key]) : cleaned[f.key];
        if (v === undefined || v === null) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: [{ field: f.key, code: 'WRONG_TYPE' }] });
        applied[f.key] = v;
      }
      const title = input.values?.[TITLE_KEY] ?? proposed[TITLE_KEY];
      if (typeof title === 'string' && title.trim()) applied[TITLE_KEY] = title.trim().slice(0, 120);
      edited = Object.keys(applied).some((k) => JSON.stringify(applied![k]) !== JSON.stringify(proposed[k]));
      status = 'accepted';
    } else if (input.decision === 'accept' && suggestion.kind === 'test_cases') {
      // Proposed cases are taken one by one: only the rows the person ticked
      // are added after the draft's own cases (US-1309).
      const editable = await this.loadEditable(ctx, projectId, itemId);
      code = editable.item.code;
      if (editable.version.number !== suggestion.versionNumber) throw new ConflictException({ code: 'SUGGESTION_OUTDATED' });
      const offered = rowsOf(proposed.test_cases);
      const chosen = [...new Set(input.rows ?? [])].sort((a, b) => a - b);
      if (!chosen.length || chosen.some((i) => i >= offered.length)) throw new BadRequestException({ code: 'NOT_IN_SUGGESTION' });
      accepted = ['test_cases'];
      rowsTaken = chosen;
      applied = { test_cases: [...rowsOf(editable.version.data.test_cases), ...chosen.map((i) => offered[i])] };
      status = chosen.length === offered.length ? 'accepted' : 'partly_accepted';
    } else if (input.decision === 'accept') {
      const editable = await this.loadEditable(ctx, projectId, itemId);
      code = editable.item.code;
      if (editable.version.number !== suggestion.versionNumber) throw new ConflictException({ code: 'SUGGESTION_OUTDATED' });
      const offered = suggestion.fieldKeys.filter((k) => proposed[k] !== undefined);
      accepted = input.fields ?? offered;
      if (!accepted.length || accepted.some((k) => !offered.includes(k))) throw new BadRequestException({ code: 'NOT_IN_SUGGESTION' });
      const values = Object.fromEntries(accepted.map((k) => [k, input.values?.[k] ?? proposed[k]]));
      // Same shape rules as the AI's own answer: the person's edits are text too.
      const defs = draftableFields(editable.form).filter((f) => accepted.includes(f.key));
      const cleaned = readDraftAnswer(JSON.stringify({ fields: values }), defs)?.values ?? {};
      const empty = accepted.filter((k) => cleaned[k] === undefined);
      if (empty.length) throw new BadRequestException({ code: 'VALIDATION_FAILED', fields: empty.map((field) => ({ field, code: 'WRONG_TYPE' })) });
      applied = cleaned;
      edited = accepted.some((k) => JSON.stringify(cleaned[k]) !== JSON.stringify(proposed[k]));
      status = accepted.length === offered.length ? 'accepted' : 'partly_accepted';
    } else {
      code = (await this.db.withTenant(ctx, (tx) => tx.item.findUniqueOrThrow({ where: { id: itemId }, select: { code: true } }))).code;
    }

    await this.db.withTenant(ctx, async (tx) => {
      const n = await tx.aiSuggestion.updateMany({
        where: { id: suggestion.id, status: 'open' },
        data: { status, acceptedFields: accepted, edited, applied: applied ? (applied as Prisma.InputJsonValue) : Prisma.DbNull, decidedAt: new Date() },
      });
      if (n.count !== 1) throw new ConflictException({ code: 'ALREADY_DECIDED' });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'ai_suggestion.decided',
        recordType: 'AiSuggestion',
        recordId: suggestion.id,
        correlationId: ctx.correlationId,
        details: {
          code,
          itemId,
          kind: suggestion.kind,
          status,
          fields: accepted,
          edited,
          aiRequestId: suggestion.aiRequestId,
          ...(newVersion ? { newVersion } : {}),
          ...(rowsTaken ? { rows: rowsTaken } : {}),
        },
      });
    });
    const result = { id: suggestion.id, status, acceptedFields: accepted, edited, applied };
    // A translation also tells the page the item's new language, and whether to reopen it first.
    return suggestion.kind === 'translate' && status === 'accepted' ? { ...result, contentLanguage: suggestion.mode, newVersion } : result;
  }

  /** The item and its current version, if this person may change it now (as for a draft save). */
  /** For AI services in this folder: the item, if this person may change it now. */
  async loadEditable(ctx: TenantContext, projectId: string, itemId: string): Promise<Editable> {
    return this.loadItem(ctx, projectId, itemId, 'edit');
  }

  /**
   * The item's current version. "view": anyone who may read the stage
   * (checks, comparison, summaries). "edit": the owner or a contributor of an
   * open version (drafting). "editor": the owner or a contributor, whatever
   * the status (dismissing a finding).
   */
  async loadItem(ctx: TenantContext, projectId: string, itemId: string, need: 'view' | 'edit' | 'editor'): Promise<Editable> {
    const found = await this.db.withTenant(ctx, (tx) =>
      tx.item.findFirst({
        where: { id: itemId, projectId },
        select: {
          id: true,
          code: true,
          title: true,
          stage: true,
          ownerId: true,
          versions: {
            orderBy: { number: 'desc' },
            take: 1,
            select: { number: true, status: true, contributorIds: true, contentLanguage: true, data: true, formKey: true, formVersion: true },
          },
        },
      }),
    );
    const version = found?.versions[0];
    if (!found || !version || !(STAGES as readonly string[]).includes(found.stage)) throw new NotFoundException({ code: 'NOT_FOUND' });
    const stage = found.stage as Stage;
    await this.permissions.assertProject(ctx, projectId, need === 'view' ? 'view' : 'edit', stage);
    if (need !== 'view') {
      if (found.ownerId !== ctx.userId && !version.contributorIds.includes(ctx.userId)) throw new ForbiddenException({ code: 'NOT_AN_EDITOR' });
      if (need === 'edit' && !EDITABLE.has(version.status)) throw new ConflictException({ code: 'NOT_EDITABLE', status: version.status });
    }
    const form = formVersion(version.formKey, version.formVersion);
    if (!form) throw new NotFoundException({ code: 'NOT_FOUND' });
    return {
      item: { id: found.id, code: found.code, title: found.title, stage, ownerId: found.ownerId },
      version: { number: version.number, status: version.status, contentLanguage: version.contentLanguage, data: (version.data ?? {}) as Record<string, unknown> },
      form,
      knowledge: KNOWLEDGE[lang(version.contentLanguage)][stage],
    };
  }

  /**
   * The approved parents the draft points to, and their approved parents
   * (an Epic's business requests for a Feature). A parent with no approved
   * version is left out: drafts are never a source (US-506, US-516).
   */
  async approvedParents(ctx: TenantContext, projectId: string, stage: Stage, data: Record<string, unknown>) {
    const out: (AiItemMaterial & { code: string })[] = [];
    const seen = new Set<string>();
    let level = parentIds(stage, data);
    for (let depth = 0; depth < 2 && level.length; depth++) {
      const next: string[] = [];
      for (const id of level) {
        if (seen.has(id) || out.length >= MAX_SOURCES) continue;
        seen.add(id);
        try {
          const m = await this.ai.itemMaterial(ctx, projectId, id, { approvedOnly: true });
          out.push({ ...m, code: m.source.code ?? '' });
          next.push(...parentIds(m.stage, m.data));
        } catch (e) {
          if (e instanceof ConflictException || e instanceof NotFoundException) continue;
          throw e;
        }
      }
      level = next;
    }
    return out;
  }

  /**
   * US-1307: the other approved items a stage 6 to 9 draft is written
   * against, besides its parents: the Feature's approved stories (design,
   * technical and test specifications), its approved functional
   * specifications (technical specification) and its approved technical
   * specifications (development plan, test strategy). Approved versions
   * only, like the parents.
   */
  async relatedMaterial(ctx: TenantContext, projectId: string, stage: Stage, data: Record<string, unknown>, have: AiItemMaterial[] = []) {
    if (stage === 'acceptance_release') return this.releaseMaterial(ctx, projectId, data, have);
    // A development plan or implementation record reaches its Feature through
    // its approved story; a test run through its approved strategy (parents).
    const holder =
      stage === 'development_preparation' || stage === 'implementation'
        ? have.find((p) => p.stage === 'user_story')?.data.parent_feature
        : stage === 'qa_validation'
          ? have.find((p) => p.stage === 'test_strategy')?.data.feature
          : data.feature;
    const featureId = typeof holder === 'string' ? holder : null;
    const wanted = RELATED[stage];
    if (!featureId || !wanted) return [];
    const ids = await this.db.withTenant(ctx, async (tx) => {
      const out: string[] = [];
      for (const s of wanted) {
        const items = await approvedData(tx, projectId, s);
        const field = s === 'user_story' ? 'parent_feature' : 'feature';
        for (const i of items) {
          const v = s === 'functional_spec' ? i.data.features : i.data[field];
          if ([v].flat().includes(featureId)) out.push(i.id);
        }
      }
      return out;
    });
    const seen = new Set(have.map((p) => p.source.id));
    const out: (AiItemMaterial & { code: string })[] = [];
    for (const id of ids) {
      if (seen.has(id) || have.length + out.length >= MAX_SOURCES) continue;
      seen.add(id);
      const m = await this.ai.itemMaterial(ctx, projectId, id, { approvedOnly: true });
      out.push({ ...m, code: m.source.code ?? '' });
    }
    return out;
  }

  /**
   * US-1708: what a release's notes are written from: its approved Features
   * (picked by code), their approved stories and implementation records, and
   * the approved test runs of their strategies (defects and known issues).
   */
  private async releaseMaterial(ctx: TenantContext, projectId: string, data: Record<string, unknown>, have: AiItemMaterial[]) {
    const codes = Array.isArray(data.features) ? data.features.filter((c): c is string => typeof c === 'string') : [];
    if (!codes.length) return [];
    const ids = await this.db.withTenant(ctx, async (tx) => {
      const features = (await approvedData(tx, projectId, 'feature')).filter((f) => codes.includes(f.code));
      const featureIds = new Set(features.map((f) => f.id));
      const stories = (await approvedData(tx, projectId, 'user_story')).filter((s) => featureIds.has(s.data.parent_feature as string));
      const storyIds = new Set(stories.map((s) => s.id));
      const plans = new Set((await approvedData(tx, projectId, 'development_preparation')).filter((p) => storyIds.has(p.data.story as string)).map((p) => p.id));
      const records = (await approvedData(tx, projectId, 'implementation')).filter((r) => plans.has(r.data.plan as string));
      const strategies = new Set((await approvedData(tx, projectId, 'test_strategy')).filter((s) => featureIds.has(s.data.feature as string)).map((s) => s.id));
      const runs = (await approvedData(tx, projectId, 'qa_validation')).filter((r) => strategies.has(r.data.strategy as string));
      return [...features, ...stories, ...records, ...runs].map((i) => i.id);
    });
    const seen = new Set(have.map((p) => p.source.id));
    const out: (AiItemMaterial & { code: string })[] = [];
    for (const id of ids) {
      if (seen.has(id) || have.length + out.length >= MAX_SOURCES) continue;
      seen.add(id);
      const m = await this.ai.itemMaterial(ctx, projectId, id, { approvedOnly: true });
      out.push({ ...m, code: m.source.code ?? '' });
    }
    return out;
  }

  materialText(m: AiItemMaterial, language: Lang) {
    const k = KNOWLEDGE[language][m.stage];
    const form = formVersionFor(m);
    const body = form ? itemText(m.data, form, k.fields) : '';
    return `${k.title} ${m.source.code} (approved version ${m.source.versionNumber}): ${m.title}\n${body}`.trim();
  }

  private async saveSuggestion(
    ctx: TenantContext,
    editable: Editable,
    projectId: string,
    result: AiResult,
    s: {
      kind: 'draft' | 'improve' | 'complete' | 'translate' | 'test_cases';
      mode?: string;
      fieldKeys: string[];
      original: Record<string, unknown>;
      proposed: Record<string, unknown>;
      openQuestions: string[];
      sources: AiSource[];
      replaces?: string;
      /** Translation: fields that came back unusable and stay in the original language. */
      untranslated?: string[];
    },
  ) {
    return this.db.withTenant(ctx, async (tx) => {
      const created = await tx.aiSuggestion.create({
        data: {
          tenantId: ctx.tenantId,
          projectId,
          itemId: editable.item.id,
          aiRequestId: result.requestId,
          kind: s.kind,
          mode: s.mode ?? null,
          versionNumber: editable.version.number,
          contentLanguage: editable.version.contentLanguage,
          fieldKeys: s.fieldKeys,
          original: s.original as Prisma.InputJsonValue,
          proposed: s.proposed as Prisma.InputJsonValue,
          openQuestions: s.openQuestions,
          sources: s.sources as unknown as Prisma.InputJsonValue,
          createdById: ctx.userId,
        },
        select: SUGGESTION_SELECT,
      });
      if (s.replaces) {
        // "Ask again": the earlier one is closed as replaced, not as rejected.
        await tx.aiSuggestion.updateMany({
          where: { id: s.replaces, itemId: editable.item.id, createdById: ctx.userId, status: 'open' },
          data: { status: 'replaced', replacedById: created.id, decidedAt: new Date() },
        });
      }
      return { ...created, usage: result.usage, finish: result.finish, untranslated: s.untranslated ?? [] };
    });
  }
}

/** Where a translation keeps the item's title among the field values. */
export const TITLE_KEY = '@title';

function jsonOf(text: string): Record<string, unknown> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  try {
    const v = start >= 0 && end > start ? JSON.parse(text.slice(start, end + 1)) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

const rowsOf = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r)) : [];

const clip = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const readTitle = (text: string) => {
  const t = jsonOf(text).title;
  return typeof t === 'string' ? t.trim() : '';
};

const unsureTerms = (text: string) => {
  const t = jsonOf(text).unsureTerms;
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 80)) : [];
};

/**
 * US-511: where each stage collects acceptance criteria, dependencies and
 * open questions. Dependencies are also listed as open questions
 * ("Depends on …"), since they become records only when a person adds them.
 */
export const COMPLETION_FIELDS: Record<Stage, string[]> = {
  business_request: ['success_measures', 'assumptions', 'constraints'],
  epic: ['success_measures', 'assumptions'],
  feature: ['acceptance_conditions', 'business_rules', 'open_questions'],
  functional_spec: ['exceptions', 'nfrs', 'open_questions'],
  user_story: ['acceptance_criteria'],
  // Stages 6 to 9 (US-1307). Test cases have their own proposal (US-1309).
  ux_ui_design: ['screens', 'open_questions'],
  technical_spec: ['risks', 'open_questions'],
  development_preparation: ['tasks', 'feature_flags'],
  test_strategy: ['risks'],
  // Stages 10 to 12 (US-1707). A test run's results and defects are typed by
  // QA, never proposed; its summary has its own request (US-1709).
  implementation: ['known_issues'],
  qa_validation: [],
  acceptance_release: ['communication'],
};

/** Existing entries first, then the new ones that are not already there. */
function addEntries(original: Record<string, unknown>, added: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(added)) {
    const before = Array.isArray(original[key]) ? (original[key] as unknown[]) : [];
    const seen = new Set(before.map(sameEntry));
    const fresh = (Array.isArray(value) ? value : []).filter((v) => !seen.has(sameEntry(v)));
    if (fresh.length) out[key] = [...before, ...fresh];
  }
  return out;
}

/** An entry compared without case, spacing or column order (the database reorders JSON keys). */
function sameEntry(v: unknown): string {
  if (typeof v === 'string') return v.trim().toLowerCase().replace(/\s+/g, ' ');
  if (v && typeof v === 'object') {
    return JSON.stringify(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sameEntry(x)]));
  }
  return JSON.stringify(v);
}

/** The approved version's own form: the data was saved against it. */
function formVersionFor(m: AiItemMaterial) {
  return formVersion(m.stage, m.formVersion);
}

/** A refusal or an answer the platform can't use is an error the person sees, with the request id. */
export function refusedOrEmpty(result: AiResult, usable: string) {
  if (result.finish === 'refused') throw new UnprocessableEntityException({ code: 'AI_REFUSED', requestId: result.requestId });
  if (!usable) throw new BadGatewayException({ code: 'AI_UNREADABLE_ANSWER', requestId: result.requestId });
}
