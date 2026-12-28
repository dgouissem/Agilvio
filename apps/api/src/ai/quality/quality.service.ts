import { BadGatewayException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import type { TenantContext } from '../../common/request-context.js';
import { TenantDb } from '../../db/tenant-db.service.js';
import { FROM_PARENT } from '../../items/parents.js';
import { AiService, parse, type AiResult, type AiSource } from '../ai.service.js';
import { valueText } from '../drafting/fields.js';
import { AiDraftingService, refusedOrEmpty, type Editable } from '../drafting/drafting.service.js';
import { styleText } from '../drafting/style.js';
import { approvedData } from '../../forms/derived-options.js';
import { KNOWLEDGE } from '../generated/knowledge.js';
import { inLanguage, languageInput, languageOf, LANGUAGES } from '../../i18n/languages.js';

export const FINDING_KINDS = ['missing', 'vague', 'contradictory', 'duplicate', 'glossary'] as const;
const MAX_FINDINGS = 15;
const MAX_POINTS = 10;

const readerInput = z.object({ language: languageInput.optional() });
const dismissInput = z.object({ reason: z.string().trim().min(3).max(500) });
const explainChecksInput = z.object({
  language: languageInput.optional(),
  findings: z.array(z.object({ check: z.string().max(60), field: z.string().max(60), severity: z.enum(['error', 'warning']).optional() })).min(1).max(30),
});

const FINDING_SELECT = {
  id: true,
  versionNumber: true,
  kind: true,
  field: true,
  text: true,
  suggestion: true,
  status: true,
  aiRequestId: true,
  createdAt: true,
} as const;

/**
 * AI quality checks (F5.3): find weak requirements (US-510), compare with
 * the approved parents (US-512), summarise review comments (US-513) and
 * explain check results (US-514). Suggested criteria (US-511) are drafting
 * suggestions: AiDraftingService.complete.
 *
 * Everything here reads; the only rows written are the AI's findings and
 * a person's dismissal of one.
 */
@Injectable()
export class AiQualityService {
  constructor(
    private readonly ai: AiService,
    private readonly drafting: AiDraftingService,
    private readonly db: TenantDb,
    private readonly audit: AuditService,
  ) {}

  /** US-510: missing, vague, contradictory or duplicate requirements, each pointing to its field. */
  async review(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(readerInput, raw ?? {});
    const e = await this.drafting.loadItem(ctx, projectId, itemId, 'view');
    const language = input.language ?? languageOf(e.version.contentLanguage);
    const result = await this.ai.run(ctx, {
      purpose: 'quality_review',
      promptId: 'quality-review',
      projectId,
      itemId,
      stage: e.item.stage,
      sources: [itemSource(e)],
      values: {
        style: styleText(await this.drafting.style(ctx)),
        language: LANGUAGES[language].name,
        stageTitle: e.knowledge.title,
        stageNotes: this.ai.stageNotes(e.item.stage),
        fields: fieldList(e),
        item: keyedText(e),
      },
    });
    const answer = readJson(result);
    const keys = new Set(e.form.fields.map((f) => f.key));
    const findings = (Array.isArray(answer.findings) ? answer.findings : [])
      .flatMap((f) => {
        const x = obj(f);
        const kind = String(x.kind ?? '');
        const text = str(x.text, 1000);
        if (!(FINDING_KINDS as readonly string[]).includes(kind) || !text) return [];
        const field = typeof x.field === 'string' && keys.has(x.field) ? x.field : null;
        return [{ kind, field, text, suggestion: str(x.suggestion, 500) || null }];
      })
      .slice(0, MAX_FINDINGS);
    return this.db.withTenant(ctx, async (tx) => {
      // A new review replaces the open findings of earlier ones; dismissed ones stay as they were.
      await tx.aiFinding.updateMany({ where: { itemId, status: 'open' }, data: { status: 'replaced' } });
      await tx.aiFinding.createMany({
        data: findings.map((f) => ({
          ...f,
          tenantId: ctx.tenantId,
          projectId,
          itemId,
          aiRequestId: result.requestId,
          versionNumber: e.version.number,
          createdById: ctx.userId,
        })),
      });
      const saved = await tx.aiFinding.findMany({ where: { itemId, aiRequestId: result.requestId }, select: FINDING_SELECT, orderBy: { createdAt: 'asc' } });
      return { requestId: result.requestId, usage: result.usage, findings: order(saved, findings) };
    });
  }

  /** The open findings of the latest review, for anyone who may read the item. */
  async findings(ctx: TenantContext, projectId: string, itemId: string) {
    await this.drafting.loadItem(ctx, projectId, itemId, 'view');
    return this.db.withTenant(ctx, (tx) =>
      tx.aiFinding.findMany({ where: { projectId, itemId, status: 'open' }, select: FINDING_SELECT, orderBy: { createdAt: 'asc' } }),
    );
  }

  /** US-510: the owner or a contributor dismisses a finding, with a reason. Audited. */
  async dismiss(ctx: TenantContext, projectId: string, itemId: string, findingId: string, raw: unknown) {
    const input = parse(dismissInput, raw);
    const e = await this.drafting.loadItem(ctx, projectId, itemId, 'editor');
    return this.db.withTenant(ctx, async (tx) => {
      const finding = await tx.aiFinding.findFirst({ where: { id: findingId, projectId, itemId }, select: { kind: true, field: true, status: true } });
      if (!finding) throw new NotFoundException({ code: 'NOT_FOUND' });
      if (finding.status !== 'open') throw new ConflictException({ code: 'FINDING_CLOSED', status: finding.status });
      const n = await tx.aiFinding.updateMany({
        where: { id: findingId, status: 'open' },
        data: { status: 'dismissed', dismissReason: input.reason, dismissedById: ctx.userId, dismissedAt: new Date() },
      });
      if (n.count !== 1) throw new ConflictException({ code: 'FINDING_CLOSED' });
      await this.audit.record(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'ai_finding.dismissed',
        recordType: 'AiFinding',
        recordId: findingId,
        correlationId: ctx.correlationId,
        details: { code: e.item.code, itemId, kind: finding.kind, field: finding.field, reason: input.reason },
      });
      return { id: findingId, status: 'dismissed' };
    });
  }

  /** US-512: what of the approved parents is not covered, and what is not in them. */
  async compareWithParent(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(readerInput, raw ?? {});
    const e = await this.drafting.loadItem(ctx, projectId, itemId, 'view');
    if (!FROM_PARENT[e.item.stage]) throw new ConflictException({ code: 'NO_PARENT_STAGE' });
    const parents = await this.drafting.approvedParents(ctx, projectId, e.item.stage, e.version.data);
    if (!parents.length) throw new ConflictException({ code: 'NO_APPROVED_PARENT' });
    const language = input.language ?? languageOf(e.version.contentLanguage);
    const contentLanguage = languageOf(e.version.contentLanguage);
    const sources: AiSource[] = [...parents.map((p) => p.source), itemSource(e)];
    const result = await this.ai.run(ctx, {
      purpose: 'compare_parent',
      promptId: 'compare-parent',
      projectId,
      itemId,
      stage: e.item.stage,
      sources,
      values: {
        language: LANGUAGES[language].name,
        stageTitle: e.knowledge.title,
        parents: parents.map((p) => this.drafting.materialText(p, contentLanguage)).join('\n\n'),
        code: e.item.code,
        version: String(e.version.number),
        status: e.version.status,
        item: keyedText(e),
      },
    });
    const answer = readJson(result);
    const codes = new Set(parents.map((p) => p.code));
    const keys = new Set(e.form.fields.map((f) => f.key));
    const list = (v: unknown) => (Array.isArray(v) ? v : []).map(obj).filter((x) => str(x.text, 1000)).slice(0, MAX_POINTS);
    return {
      requestId: result.requestId,
      usage: result.usage,
      sources,
      notCovered: list(answer.notCovered).map((x) => ({
        text: str(x.text, 1000),
        parentCode: typeof x.parentCode === 'string' && codes.has(x.parentCode) ? x.parentCode : null,
      })),
      notInParent: list(answer.notInParent).map((x) => ({
        text: str(x.text, 1000),
        field: typeof x.field === 'string' && keys.has(x.field) ? x.field : null,
      })),
    };
  }

  /** US-513: the open review comments as a short list of what to fix, each point linked to its comments. */
  async summariseComments(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(readerInput, raw ?? {});
    const e = await this.drafting.loadItem(ctx, projectId, itemId, 'view');
    const comments = await this.db.withTenant(ctx, (tx) =>
      tx.comment.findMany({
        where: { itemId },
        select: { id: true, field: true, parentId: true, body: true, resolvedAt: true },
        orderBy: { createdAt: 'asc' },
        take: 300,
      }),
    );
    const openRoots = comments.filter((c) => !c.parentId && !c.resolvedAt);
    if (!openRoots.length) throw new ConflictException({ code: 'NO_OPEN_COMMENTS' });
    const rootIds = new Set(openRoots.map((c) => c.id));
    const used = comments.filter((c) => rootIds.has(c.id) || (c.parentId && rootIds.has(c.parentId)));
    const label = new Map(used.map((c, i) => [c.id, `C${i + 1}`]));
    const byLabel = new Map(used.map((c, i) => [`C${i + 1}`, c.id]));
    const where = (field: string | null) => (field ? `${e.knowledge.fields[field]?.label ?? field} [${field}]` : 'whole item');
    const lines = used.map((c) =>
      c.parentId ? `[${label.get(c.id)}] reply to ${label.get(c.parentId)}: ${c.body}` : `[${label.get(c.id)}] on ${where(c.field)}: ${c.body}`,
    );
    const language = input.language ?? languageOf(e.version.contentLanguage);
    const result = await this.ai.run(ctx, {
      purpose: 'summarise_comments',
      promptId: 'summarise-comments',
      projectId,
      itemId,
      stage: e.item.stage,
      sources: [itemSource(e)],
      values: { language: LANGUAGES[language].name, stageTitle: e.knowledge.title, fields: fieldList(e), comments: lines.join('\n') },
    });
    const answer = readJson(result);
    const points = (Array.isArray(answer.points) ? answer.points : [])
      .map(obj)
      .flatMap((p) => {
        const text = str(p.text, 600);
        const commentIds = [...new Set((Array.isArray(p.comments) ? p.comments : []).flatMap((l) => (typeof l === 'string' && byLabel.has(l) ? [byLabel.get(l)!] : [])))];
        return text ? [{ text, commentIds }] : [];
      })
      .slice(0, MAX_POINTS);
    return { requestId: result.requestId, usage: result.usage, commentCount: used.length, points };
  }

  /**
   * US-1709: one test run in short, for QA: how it went, what failed, the
   * stories at risk and what to retest. Read-only: nothing is stored but the
   * request log, and every case, defect and story it names is one of the
   * run's own (others are dropped).
   */
  async summariseTestRun(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(readerInput, raw ?? {});
    const e = await this.drafting.loadItem(ctx, projectId, itemId, 'view');
    if (e.item.stage !== 'qa_validation') throw new ConflictException({ code: 'NOT_A_TEST_RUN' });
    const data = e.version.data;
    const results = rowsOf(data.results);
    if (!results.some((r) => str(r.result, 40))) throw new ConflictException({ code: 'NO_RESULTS' });
    const defects = rowsOf(data.defects);
    const strategyId = typeof data.strategy === 'string' ? data.strategy : '';
    const strategy = strategyId ? (await this.db.withTenant(ctx, (tx) => approvedData(tx, projectId, 'test_strategy', strategyId)))[0] : undefined;
    const cases = new Map(rowsOf(strategy?.data.test_cases).flatMap((c) => (str(c.id, 20) ? [[str(c.id, 20)!, c] as const] : [])));
    const caseIds = new Set([...cases.keys(), ...results.map((r) => str(r.case, 20)).filter((c): c is string => !!c)]);
    const defectIds = new Set(defects.map((d) => str(d.id, 20)).filter((d): d is string => !!d));
    const storyOf = (caseId: string | null) => (caseId ? str(cases.get(caseId)?.story, 40) : null);
    const stories = new Set([...cases.values()].map((c) => str(c.story, 40)).filter((s): s is string => !!s));
    const resultOf = new Map(results.map((r) => [str(r.case, 20), str(r.result, 40)]));
    const lines = [
      `Test run ${e.item.code}: ${e.item.title}`,
      `Strategy ${strategy?.code ?? '(not approved)'}${strategy ? `: ${strategy.title}` : ''}`,
      'Test cases:',
      ...[...caseIds].map((id) => {
        const c = cases.get(id);
        const r = results.find((x) => str(x.case, 20) === id);
        return `- ${id}${storyOf(id) ? ` [${storyOf(id)}]` : ''} ${str(c?.title, 300) ?? ''}: ${resultOf.get(id) ?? 'not run'}${str(r?.notes, 500) ? ` (${str(r?.notes, 500)})` : ''}`;
      }),
      'Defects:',
      ...(defects.length
        ? defects.map((d) => `- ${str(d.id, 20)} ${str(d.severity, 20) ?? ''} ${str(d.status, 20) ?? ''}${str(d.case, 20) ? ` on ${str(d.case, 20)}` : ''}: ${str(d.title, 300) ?? ''}`)
        : ['(none)']),
    ];
    const language = input.language ?? languageOf(e.version.contentLanguage);
    const result = await this.ai.run(ctx, {
      purpose: 'summarise_test_run',
      promptId: 'summarise-test-run',
      projectId,
      itemId,
      stage: e.item.stage,
      sources: [itemSource(e), ...(strategy ? [{ kind: 'item_version' as const, id: strategy.id, code: strategy.code }] : [])] as AiSource[],
      values: { language: LANGUAGES[language].name, run: lines.join('\n') },
    });
    const answer = readJson(result);
    const list = (v: unknown, key: 'case' | 'story') =>
      (Array.isArray(v) ? v : [])
        .map(obj)
        .flatMap((p) => {
          const text = str(p.text, 600);
          const ref = str(p[key], 40);
          const ok = ref && (key === 'case' ? caseIds.has(ref) : stories.has(ref));
          if (!text || !ok) return [];
          const defect = str(p.defect, 20);
          return [{ [key]: ref, ...(defect && defectIds.has(defect) ? { defect } : {}), text }];
        })
        .slice(0, MAX_POINTS);
    const summary = str(answer.summary, 1500);
    if (!summary) throw new BadGatewayException({ code: 'AI_UNREADABLE_ANSWER', requestId: result.requestId });
    return {
      requestId: result.requestId,
      usage: result.usage,
      summary,
      failed: list(answer.failed, 'case'),
      atRisk: list(answer.atRisk, 'story'),
      retest: list(answer.retest, 'case'),
    };
  }

  /** US-514: each check result in plain words, with how to fix it. */
  async explainChecks(ctx: TenantContext, projectId: string, itemId: string, raw: unknown) {
    const input = parse(explainChecksInput, raw);
    const e = await this.drafting.loadItem(ctx, projectId, itemId, 'view');
    const language = input.language ?? languageOf(e.version.contentLanguage);
    const k = inLanguage(KNOWLEDGE, language)[e.item.stage];
    const results = input.findings.map((f, i) => {
      const field = k.fields[f.field];
      const message = k.checks[f.check] ?? f.check;
      const kind = f.severity === 'warning' ? 'Warning' : 'Must fix';
      return `${i + 1}. ${kind}. Field "${field?.label ?? f.field}" (help: ${field?.help ?? ''}): ${message}`;
    });
    const result = await this.ai.run(ctx, {
      purpose: 'explain_checks',
      promptId: 'explain-checks',
      projectId,
      itemId,
      stage: e.item.stage,
      sources: [itemSource(e), { kind: 'knowledge_centre', code: `${e.item.stage}.checks` }],
      values: { language: LANGUAGES[language].name, stageTitle: k.title, results: results.join('\n'), item: keyedText(e) },
    });
    const answer = readJson(result);
    const byN = new Map(
      (Array.isArray(answer.explanations) ? answer.explanations : []).map(obj).map((x) => [Number(x.n), str(x.text, 800)] as const),
    );
    return { requestId: result.requestId, usage: result.usage, explanations: input.findings.map((_, i) => byN.get(i + 1) || null) };
  }
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const rowsOf = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object') : []);

/** The JSON object in an answer; a refusal or an answer with none is an error the person sees. */
function readJson(result: AiResult): Record<string, unknown> {
  if (result.finish === 'refused') refusedOrEmpty(result, '');
  const start = result.text.indexOf('{');
  const end = result.text.lastIndexOf('}');
  try {
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(result.text.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    }
  } catch {
    // Falls through to the error.
  }
  throw new BadGatewayException({ code: 'AI_UNREADABLE_ANSWER', requestId: result.requestId });
}

function itemSource(e: Editable): AiSource {
  const approved = e.version.status === 'approved' || e.version.status === 'superseded';
  return { kind: approved ? 'item_version' : 'item_draft', id: e.item.id, code: e.item.code, versionNumber: e.version.number };
}

/** Every field with its key and help, so the AI can point to fields by key. */
function fieldList(e: Editable) {
  return e.form.fields.map((f) => `- ${f.key}: ${e.knowledge.fields[f.key]?.label ?? f.key}. ${e.knowledge.fields[f.key]?.help ?? ''}`.trim()).join('\n');
}

/** The item's content with each field's key, empty fields included (missing parts matter). */
function keyedText(e: Editable) {
  const lines = [`Title: ${e.item.title}`];
  for (const f of e.form.fields) {
    const label = e.knowledge.fields[f.key]?.label ?? f.key;
    const value = e.version.data[f.key];
    const filled = value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && !value.length);
    const text = valueText(value) || (filled ? '(filled in: a person or a linked item)' : '');
    lines.push(text.includes('\n') ? `${label} [${f.key}]:\n${text}` : `${label} [${f.key}]: ${text || '(empty)'}`);
  }
  return lines.join('\n');
}

/** Rows come back from the database in any order; keep the AI's (most important first). */
function order<T extends { kind: string; text: string; field: string | null }>(saved: T[], wanted: { kind: string; text: string; field: string | null }[]) {
  const rest = [...saved];
  return wanted.flatMap((w) => {
    const i = rest.findIndex((s) => s.kind === w.kind && s.text === w.text && s.field === w.field);
    return i < 0 ? [] : rest.splice(i, 1);
  });
}
