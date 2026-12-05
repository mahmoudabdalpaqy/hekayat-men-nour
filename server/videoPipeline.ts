import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomicFile.ts';
import { summariseExtractive, summaryLevel, type SummarySource, type SummaryLine } from './extractiveSummary.ts';
import { scenesFromSummaryLines, SCENE_FROM_SOURCE_LIMITS, type SourcedScene } from './videoScenesFromSource.ts';
import { srtFromScenes } from './captions.ts';

/**
 * The video pipeline as 12 named stages (mandate 13.2), kept on the server so a project survives closing the browser
 * and a stopped export never loses the work before it.
 *
 *  1 source  2 extract  3 summary  4 script  5 scenes  6 visuals  7 voice  8 titles  9 subtitles  10 sources
 *  11 preview  12 export
 *
 * What the server really runs, with no model and no cost: 1 to 6 and 8 to 10, all built from sentences that already
 * exist in a book of the caller's library (nothing is written by a machine; every scene keeps its page).
 * What it does NOT run: 7 voice (a voice is chosen or recorded in the studio, so auto mode marks it skipped and says
 * so), 11 preview and 12 export (they happen in the studio on the user's device; the studio reports them done).
 *
 * Two modes. "auto" runs every server stage in a row and stops at the preview for a human look.
 * "interactive" also stops after script, scenes, voice, titles and subtitles so the user can edit and approve.
 */
export const STAGES = ['source', 'extract', 'summary', 'script', 'scenes', 'visuals', 'voice', 'titles', 'subtitles', 'sources', 'preview', 'export'] as const;
export type StageId = (typeof STAGES)[number];
export type StageStatus = 'pending' | 'running' | 'done' | 'needs_review' | 'skipped' | 'failed';
export type PipelineMode = 'auto' | 'interactive';
export const SOURCE_KINDS = ['book', 'chapter', 'pages', 'summary', 'topic'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

const SERVER_STAGES: ReadonlySet<StageId> = new Set<StageId>(['source', 'extract', 'summary', 'script', 'scenes', 'visuals', 'voice', 'titles', 'subtitles', 'sources']);
const INTERACTIVE_STOPS: ReadonlySet<StageId> = new Set<StageId>(['script', 'scenes', 'voice', 'titles', 'subtitles']);

export class PipelineError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 422, readonly code: string) { super(message); }
}

export interface StageState { status: StageStatus; updatedAt: string; detail?: string; error?: string }
export interface PipelineSource { kind: SourceKind; bookId: string; fromPage?: number; toPage?: number; topic?: string }
export interface PipelineSettings { level: number; durationSec: number; maxScenes: number; videoMode: 'whiteboard' | 'infographic' | 'storytelling' }
export interface PipelineArtifacts {
  bookTitle?: string;
  extract?: { chunks: number; pages: number[]; chars: number };
  summaryLines?: SummaryLine[];
  script?: Array<{ text: string; page: number }>;
  scenes?: Array<SourcedScene & { userEdited?: boolean }>;
  titles?: { opening: string; subtitle: string };
  srt?: { srt: string; segments: number; totalSec: number };
  sourcesOutro?: string[];
  videoUrl?: string;
}
export interface PipelineRecord {
  id: string; ownerUid: string; title: string; mode: PipelineMode;
  source: PipelineSource; settings: PipelineSettings;
  stages: Record<StageId, StageState>;
  artifacts: PipelineArtifacts;
  history: Array<{ at: string; stage: StageId | 'project'; event: string }>;
  revision: number; createdAt: string; updatedAt: string;
}

export interface BookForPipeline { bookTitle: string; chunks: SummarySource[] }
export interface PipelineDeps { loadBook(uid: string, bookId: string): Promise<BookForPipeline | null> }

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_PIPELINES_PER_USER = 30;
const now = () => new Date().toISOString();
const asPage = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 100000 ? v : undefined);
const idx = (s: StageId) => STAGES.indexOf(s);

export function cleanSource(raw: unknown): PipelineSource {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const kind = b.kind;
  if (typeof kind !== 'string' || !(SOURCE_KINDS as readonly string[]).includes(kind)) {
    throw new PipelineError('The server builds videos from a book, a chapter, a page range, a summary or a topic inside a book. Stories and encyclopedia entries are not supported by this pipeline yet.', 400, 'SOURCE_NOT_SUPPORTED');
  }
  if (typeof b.bookId !== 'string' || !ID_RE.test(b.bookId)) throw new PipelineError('A valid book is required.', 400, 'BAD_INPUT');
  const out: PipelineSource = { kind: kind as SourceKind, bookId: b.bookId };
  if (kind === 'chapter' || kind === 'pages') {
    const from = asPage(b.fromPage); const to = asPage(b.toPage);
    if (!from || !to || to < from) throw new PipelineError('A page range (from, to) is required for a chapter or pages.', 400, 'BAD_INPUT');
    out.fromPage = from; out.toPage = to;
  }
  if (kind === 'topic') {
    const t = typeof b.topic === 'string' ? b.topic.trim() : '';
    if (!t || t.length > 200) throw new PipelineError('A topic of up to 200 characters is required.', 400, 'BAD_INPUT');
    out.topic = t;
  }
  return out;
}

export function cleanSettings(raw: unknown): PipelineSettings {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.round(v))) : d);
  const vm = b.videoMode === 'infographic' || b.videoMode === 'storytelling' ? b.videoMode : 'whiteboard';
  return {
    level: summaryLevel(int(b.level, 1, 10, 3)).level,
    durationSec: int(b.durationSec, SCENE_FROM_SOURCE_LIMITS.minDurationSec, SCENE_FROM_SOURCE_LIMITS.maxDurationSec, 120),
    maxScenes: int(b.maxScenes, 1, SCENE_FROM_SOURCE_LIMITS.maxScenes, 10),
    videoMode: vm,
  };
}

function freshStages(): Record<StageId, StageState> {
  const t = now();
  return Object.fromEntries(STAGES.map((s) => [s, { status: 'pending', updatedAt: t } as StageState])) as Record<StageId, StageState>;
}

export class VideoPipelineStore {
  private lock: Promise<unknown> = Promise.resolve();
  constructor(private readonly root: string, private readonly deps: PipelineDeps) {}

  private dir(uid: string) {
    if (!UID_RE.test(uid)) throw new PipelineError('Invalid user.', 400, 'BAD_INPUT');
    return path.join(this.root, 'tenants', uid, 'video-pipeline');
  }
  private file(uid: string, id: string) {
    if (!ID_RE.test(id)) throw new PipelineError('Pipeline id is not valid.', 400, 'BAD_INPUT');
    return path.join(this.dir(uid), `${id}.json`);
  }
  private readFile(uid: string, id: string): PipelineRecord {
    let raw: string;
    try { raw = fs.readFileSync(this.file(uid, id), 'utf8'); } catch { throw new PipelineError('Video project not found.', 404, 'NOT_FOUND'); }
    let rec: PipelineRecord;
    try { rec = JSON.parse(raw) as PipelineRecord; } catch { throw new PipelineError('The saved video project could not be read.', 422, 'CORRUPT'); }
    // A stage left "running" means the server stopped in the middle of it: it is simply pending again.
    for (const s of STAGES) if (rec.stages[s]?.status === 'running') rec.stages[s] = { status: 'pending', updatedAt: now(), detail: 'The server stopped while this stage was running; it will run again.' };
    return rec;
  }
  private save(rec: PipelineRecord) {
    rec.revision += 1; rec.updatedAt = now();
    writeFileAtomic(this.file(rec.ownerUid, rec.id), JSON.stringify(rec));
  }
  private async mutate<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.lock.then(fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  // ---- reads ----
  list(uid: string): Array<Pick<PipelineRecord, 'id' | 'title' | 'mode' | 'source' | 'stages' | 'createdAt' | 'updatedAt'>> {
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir(uid)).filter((n) => n.endsWith('.json')); } catch { return []; }
    const out = [];
    for (const n of names) {
      try { const r = this.readFile(uid, n.slice(0, -5)); out.push({ id: r.id, title: r.title, mode: r.mode, source: r.source, stages: r.stages, createdAt: r.createdAt, updatedAt: r.updatedAt }); } catch { /* skip unreadable */ }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  get(uid: string, id: string): PipelineRecord { return this.readFile(uid, id); }

  // ---- writes ----
  async create(uid: string, input: { title?: unknown; mode?: unknown; source: unknown; settings?: unknown }): Promise<PipelineRecord> {
    return this.mutate(async () => {
      const source = cleanSource(input.source);
      const settings = cleanSettings(input.settings);
      const mode: PipelineMode = input.mode === 'interactive' ? 'interactive' : 'auto';
      if (this.list(uid).length >= MAX_PIPELINES_PER_USER) throw new PipelineError(`You can keep up to ${MAX_PIPELINES_PER_USER} video projects. Delete one first.`, 409, 'TOO_MANY');
      const title = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : '';
      const rec: PipelineRecord = {
        id: `vp_${crypto.randomBytes(8).toString('hex')}`, ownerUid: uid, title: title || 'مشروع فيديو', mode, source, settings,
        stages: freshStages(), artifacts: {}, history: [{ at: now(), stage: 'project', event: `created (${mode})` }],
        revision: 0, createdAt: now(), updatedAt: now(),
      };
      this.save(rec);
      return rec;
    });
  }

  async remove(uid: string, id: string): Promise<void> {
    return this.mutate(() => { this.readFile(uid, id); fs.rmSync(this.file(uid, id), { force: true }); });
  }

  /** Runs server stages in order until one needs a human, fails, or the server part is over. Progress is saved after every stage. */
  async run(uid: string, id: string): Promise<PipelineRecord> {
    return this.mutate(async () => {
      const rec = this.readFile(uid, id);
      for (const stage of STAGES) {
        const st = rec.stages[stage];
        if (st.status === 'done' || st.status === 'skipped') continue;
        if (st.status === 'needs_review') break; // a person has to approve this one first
        if (st.status === 'failed') st.status = 'pending'; // a deliberate re-run retries a failed stage
        if (!SERVER_STAGES.has(stage)) {
          // preview and export belong to the studio. Preview waits for a human look; export never starts by itself.
          if (stage === 'preview' && st.status === 'pending') this.set(rec, stage, 'needs_review', 'Open the project in the studio, check the low-quality preview, then approve.');
          break;
        }
        this.set(rec, stage, 'running');
        this.save(rec);
        try {
          const outcome = await this.execute(rec, uid, stage);
          this.set(rec, stage, outcome.status, outcome.detail);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          rec.stages[stage] = { status: 'failed', updatedAt: now(), error: msg.slice(0, 500) };
          rec.history.push({ at: now(), stage, event: `failed: ${msg.slice(0, 200)}` });
          this.save(rec);
          return rec;
        }
        this.save(rec);
        if (rec.stages[stage].status === 'needs_review') break;
      }
      this.save(rec);
      return rec;
    });
  }

  private set(rec: PipelineRecord, stage: StageId, status: StageStatus, detail?: string) {
    rec.stages[stage] = { status, updatedAt: now(), ...(detail ? { detail } : {}) };
    rec.history.push({ at: now(), stage, event: status + (detail ? `: ${detail.slice(0, 160)}` : '') });
  }

  private async execute(rec: PipelineRecord, uid: string, stage: StageId): Promise<{ status: StageStatus; detail: string }> {
    const a = rec.artifacts;
    const interactiveStop = rec.mode === 'interactive' && INTERACTIVE_STOPS.has(stage);
    const finish = (detail: string): { status: StageStatus; detail: string } => ({ status: interactiveStop ? 'needs_review' : 'done', detail });
    const needBook = async (): Promise<BookForPipeline> => {
      const book = await this.deps.loadBook(uid, rec.source.bookId);
      if (!book) throw new Error('The book is not in your library any more.');
      return book;
    };
    const inRange = (c: SummarySource) => {
      const { fromPage, toPage } = rec.source;
      return (fromPage === undefined || c.pdfPageNumber >= fromPage) && (toPage === undefined || c.pdfPageNumber <= toPage);
    };
    switch (stage) {
      case 'source': {
        const book = await needBook();
        a.bookTitle = book.bookTitle;
        return { status: 'done', detail: `${book.bookTitle} (${rec.source.kind})` };
      }
      case 'extract': {
        const book = await needBook();
        const chunks = book.chunks.filter(inRange);
        if (chunks.length === 0) throw new Error('No text was found in the chosen range of this book.');
        a.extract = { chunks: chunks.length, pages: Array.from(new Set(chunks.map((c) => c.pdfPageNumber))).sort((x, y) => x - y), chars: chunks.reduce((n, c) => n + c.text.length, 0) };
        return { status: 'done', detail: `${chunks.length} text parts from ${a.extract.pages.length} pages` };
      }
      case 'summary': {
        const book = await needBook();
        const lvl = summaryLevel(rec.settings.level);
        const res = summariseExtractive(book.chunks, { fromPage: rec.source.fromPage, toPage: rec.source.toPage, topic: rec.source.topic, maxSentences: lvl.maxSentences, maxChars: lvl.maxChars });
        if (res.lines.length === 0) throw new Error('No sentence in this range was suitable for a summary.');
        a.summaryLines = res.lines;
        return { status: 'done', detail: `${res.lines.length} sentences copied from the book, each with its page` };
      }
      case 'script': {
        const lines = a.summaryLines ?? [];
        a.script = lines.map((l) => ({ text: l.text, page: l.pdfPageNumber }));
        return finish(`script = the summary sentences in book order (${a.script.length} lines); nothing was written by a machine`);
      }
      case 'scenes': {
        const built = scenesFromSummaryLines({ bookId: rec.source.bookId, bookTitle: a.bookTitle ?? '', lines: a.summaryLines ?? [], mode: rec.settings.videoMode, durationSec: rec.settings.durationSec, maxScenes: rec.settings.maxScenes });
        if (built.scenes.length === 0) throw new Error('No scene could be built from this summary.');
        a.scenes = built.scenes;
        return finish(`${built.scenes.length} scenes, ${built.totalDurationSec} seconds, ${built.droppedLines} summary lines not used`);
      }
      case 'visuals': {
        const scenes = a.scenes ?? [];
        const missing = scenes.filter((s) => !s.backdropImage || !s.visualPrompt).length;
        if (missing > 0) throw new Error(`${missing} scenes have no visual.`);
        return { status: 'done', detail: `${scenes.length} scenes use fixed figurative motifs (no people, no generated images)` };
      }
      case 'voice': {
        if (rec.mode === 'interactive') return { status: 'needs_review', detail: 'Choose a voice in the studio (upload, record with your consent, or the local voice) or skip it for a silent video with subtitles.' };
        return { status: 'skipped', detail: 'Auto mode adds no voice: no paid voice service is used. Add one in the studio if you want it.' };
      }
      case 'titles': {
        const range = rec.source.fromPage ? `ص ${rec.source.fromPage}–${rec.source.toPage}` : rec.source.topic ? `موضوع: ${rec.source.topic}` : '';
        a.titles = { opening: a.bookTitle ?? rec.title, subtitle: range };
        return finish(`opening title: ${a.titles.opening}`);
      }
      case 'subtitles': {
        const r = srtFromScenes((a.scenes ?? []).map((s) => ({ text: s.subtitleText || s.narrationText, durationSec: s.durationSec })));
        a.srt = { srt: r.srt, segments: r.segments.length, totalSec: r.totalSec };
        return finish(`${r.segments.length} subtitle segments, ${r.totalSec} seconds, the words on screen`);
      }
      case 'sources': {
        a.sourcesOutro = Array.from(new Set((a.scenes ?? []).map((s) => s.sourceCitation)));
        return { status: 'done', detail: `${a.sourcesOutro.length} cited pages for the closing sources card` };
      }
      default:
        throw new Error('This stage runs in the studio.');
    }
  }

  /** Approve a stage that is waiting for a person (script, scenes, voice, titles, subtitles, preview). */
  async approve(uid: string, id: string, stage: StageId): Promise<PipelineRecord> {
    return this.mutate(() => {
      const rec = this.readFile(uid, id);
      if (rec.stages[stage].status !== 'needs_review') throw new PipelineError('This stage is not waiting for approval.', 409, 'NOT_WAITING');
      this.set(rec, stage, 'done', 'approved by the owner');
      this.save(rec);
      return rec;
    });
  }

  /** Voice may be skipped by the owner. Nothing else may. */
  async skip(uid: string, id: string, stage: StageId): Promise<PipelineRecord> {
    return this.mutate(() => {
      const rec = this.readFile(uid, id);
      if (stage !== 'voice') throw new PipelineError('Only the voice stage can be skipped.', 409, 'NOT_SKIPPABLE');
      if (rec.stages[stage].status === 'done') throw new PipelineError('This stage is already done.', 409, 'ALREADY_DONE');
      this.set(rec, stage, 'skipped', 'skipped by the owner: silent video with subtitles');
      this.save(rec);
      return rec;
    });
  }

  /** Redo a stage: it and every later stage go back to pending and their products are dropped. */
  async redo(uid: string, id: string, stage: StageId): Promise<PipelineRecord> {
    return this.mutate(() => {
      const rec = this.readFile(uid, id);
      this.resetFrom(rec, stage, 'redo');
      this.save(rec);
      return rec;
    });
  }

  private resetFrom(rec: PipelineRecord, stage: StageId, why: string) {
    for (const s of STAGES.slice(idx(stage))) rec.stages[s] = { status: 'pending', updatedAt: now() };
    const a = rec.artifacts;
    const drop: Partial<Record<StageId, Array<keyof PipelineArtifacts>>> = {
      extract: ['extract'], summary: ['summaryLines'], script: ['script'], scenes: ['scenes'], titles: ['titles'], subtitles: ['srt'], sources: ['sourcesOutro'], export: ['videoUrl'],
    };
    for (const s of STAGES.slice(idx(stage))) for (const k of drop[s] ?? []) delete a[k];
    rec.history.push({ at: now(), stage, event: `${why}: this stage and the ones after it start again` });
  }

  /**
   * The owner edits scene text, titles and timing (interactive mode). Only those fields are taken from the request,
   * scenes are matched by id, and visuals, citations and pages stay as the server built them. Everything after the
   * scenes stage starts again, because subtitles and sources depend on the scenes.
   */
  async editScenes(uid: string, id: string, edits: unknown): Promise<PipelineRecord> {
    return this.mutate(() => {
      const rec = this.readFile(uid, id);
      const cur = rec.artifacts.scenes;
      if (!cur || rec.stages.scenes.status === 'pending') throw new PipelineError('The scenes are not built yet.', 409, 'NO_SCENES');
      if (!Array.isArray(edits) || edits.length === 0 || edits.length > SCENE_FROM_SOURCE_LIMITS.maxScenes) throw new PipelineError('A list of scene edits is required.', 400, 'BAD_INPUT');
      const byId = new Map(cur.map((s) => [s.sceneId, s]));
      const seen = new Set<string>();
      const next: typeof cur = [];
      for (const raw of edits) {
        const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const base = typeof e.sceneId === 'string' ? byId.get(e.sceneId) : undefined;
        if (!base || seen.has(base.sceneId)) throw new PipelineError('A scene edit names a scene that does not exist or repeats one.', 400, 'BAD_INPUT');
        seen.add(base.sceneId);
        const s = { ...base };
        if (e.narrationText !== undefined) {
          if (typeof e.narrationText !== 'string' || !e.narrationText.trim() || e.narrationText.length > 2000) throw new PipelineError('Scene text must be 1 to 2000 characters.', 400, 'BAD_INPUT');
          if (e.narrationText.trim() !== base.narrationText) { s.narrationText = e.narrationText.trim(); s.subtitleText = s.narrationText; s.userEdited = true; }
        }
        if (e.title !== undefined) {
          if (typeof e.title !== 'string' || e.title.length > 120) throw new PipelineError('Scene title must be up to 120 characters.', 400, 'BAD_INPUT');
          s.title = e.title.trim();
        }
        if (e.durationSec !== undefined) {
          if (typeof e.durationSec !== 'number' || !Number.isFinite(e.durationSec) || e.durationSec < 1 || e.durationSec > 120) throw new PipelineError('Scene duration must be 1 to 120 seconds.', 400, 'BAD_INPUT');
          s.durationSec = Math.round(e.durationSec);
        }
        next.push(s);
      }
      next.forEach((s, i) => { s.order = i + 1; });
      rec.artifacts.scenes = next;
      this.resetFrom(rec, 'visuals', 'scenes edited');
      this.set(rec, 'scenes', 'needs_review', 'edited by the owner; approve to continue');
      this.save(rec);
      return rec;
    });
  }

  /** The studio reports preview or export finished. Export needs everything before it settled and a local video address. */
  async complete(uid: string, id: string, stage: StageId, videoUrl?: unknown): Promise<PipelineRecord> {
    return this.mutate(() => {
      const rec = this.readFile(uid, id);
      if (stage !== 'preview' && stage !== 'export') throw new PipelineError('Only preview and export are completed by the studio.', 409, 'NOT_STUDIO_STAGE');
      for (const s of STAGES.slice(0, idx(stage))) {
        const v = rec.stages[s].status;
        if (v !== 'done' && v !== 'skipped') throw new PipelineError(`Stage "${s}" is not finished yet.`, 409, 'EARLIER_STAGE_OPEN');
      }
      if (stage === 'export') {
        if (typeof videoUrl !== 'string' || !/^\/[A-Za-z0-9_\-./]{1,300}$/.test(videoUrl) || videoUrl.includes('..')) throw new PipelineError('A local video address is required.', 400, 'BAD_INPUT');
        rec.artifacts.videoUrl = videoUrl;
      }
      this.set(rec, stage, 'done', stage === 'export' ? 'exported in the studio' : 'previewed in the studio');
      this.save(rec);
      return rec;
    });
  }
}

/** Plain summary for a progress bar: how many stages are settled, and the first one that is not. */
export function progressOf(rec: Pick<PipelineRecord, 'stages'>): { settled: number; total: number; next: StageId | null } {
  let settled = 0; let next: StageId | null = null;
  for (const s of STAGES) {
    const v = rec.stages[s].status;
    if (v === 'done' || v === 'skipped') settled += 1; else if (!next) next = s;
  }
  return { settled, total: STAGES.length, next };
}
