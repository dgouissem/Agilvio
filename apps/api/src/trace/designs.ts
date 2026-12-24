/**
 * F9.2: designs on the trace. A design (stage 6) covers stories of its
 * Feature by code and gives each screen the stories it shows (US-902).
 * These helpers read that back: the screens and design files of a story
 * (US-905), and the approved stories no approved design covers (US-906).
 */
import type { Tx } from '../db/tenant-db.service.js';

type Data = Record<string, unknown>;

/** The data of the approved version of each design of the project. */
export async function approvedDesignData(tx: Tx, projectId: string): Promise<Data[]> {
  const designs = await tx.item.findMany({
    where: { projectId, stage: 'ux_ui_design', status: { notIn: ['rejected', 'superseded'] } },
    select: { versions: { where: { status: 'approved' }, orderBy: { number: 'desc' }, take: 1, select: { data: true } } },
  });
  return designs.flatMap((d) => (d.versions[0] ? [(d.versions[0].data ?? {}) as Data] : []));
}

export interface DesignItem {
  id: string;
  code: string;
  title: string;
  status: string;
  data: Data;
}

export interface StoryItem {
  id: string;
  code: string;
  title: string;
  status: string;
  data: Data;
}

/** Statuses that no longer count: a rejected or replaced design shows nothing. */
const GONE = new Set(['rejected', 'superseded']);

/** US-905: each live design covering the story, with the screens that show it and their files. */
export function designsOfStory(storyCode: string, designs: DesignItem[]) {
  return designs
    .filter((d) => !GONE.has(d.status) && strings(d.data.covered_stories).includes(storyCode))
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((d) => {
      const screens = rows(d.data.screens)
        .filter((s) => strings(s.stories).includes(storyCode))
        .map((s) => ({ id: text(s.id), screen: text(s.screen), purpose: text(s.purpose) }));
      const ids = new Set(screens.map((s) => s.id).filter(Boolean));
      // A file named for one of these screens, or for no screen in particular.
      const links = rows(d.data.design_links)
        .filter((l) => text(l.url) && (!text(l.screen) || ids.has(text(l.screen).toUpperCase())))
        .map((l) => ({ url: text(l.url), kind: text(l.kind) || null, screen: text(l.screen) || null }));
      return { id: d.id, code: d.code, title: d.title, status: d.status, screens, links };
    });
}

/**
 * US-906: approved stories that no approved design covers. `approved` holds
 * the data of each design's approved version, so a design reopened for a
 * change still counts for what was approved.
 */
export function storiesWithoutDesign(stories: StoryItem[], approved: Data[]) {
  const covered = new Set(approved.flatMap((d) => strings(d.covered_stories)));
  return stories
    .filter((s) => s.status === 'approved' && !covered.has(s.code))
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((s) => ({ id: s.id, code: s.code, title: s.title, featureId: typeof s.data.parent_feature === 'string' ? s.data.parent_feature : null }));
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];
}

function rows(v: unknown): Data[] {
  return Array.isArray(v) ? v.filter((r): r is Data => !!r && typeof r === 'object') : [];
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}
