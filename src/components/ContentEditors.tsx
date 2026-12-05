import { useState } from 'react';
import { useI18n } from '../i18n';
import { authFetch } from '../lib/apiClient';

/** Forms for the encyclopedia and the academy. They only collect text and send it to the same server rules as before:
 *  nothing here can skip the source requirement or the independent-reviewer rule, the server refuses it and the
 *  refusal is shown as it came. */
export interface Source { title: string; page?: string; url?: string; bookId?: string }
export interface Claim { id?: string; kind: string; text: string; sources: Source[] }
export interface EntryDraft {
  id?: string; kind: string; title: string; aliases?: string[]; summary: string; claims: Claim[];
  dates?: { label: string; hijri?: string | null; gregorian?: string | null; source: Source }[];
  relations?: { entryId: string; kind: string }[];
}
export interface LessonDraft { id?: string; title: string; body: string; sources: Source[] }
export interface QuestionDraft {
  id?: string; kind: 'mcq' | 'essay'; prompt: string; choices?: string[]; answerIndex?: number; modelAnswer?: string; sources: Source[];
}

const inp = 'rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs';
const btn = 'rounded border border-[#E4E6E1] dark:border-[#243530] px-3 py-1 text-xs font-bold';
const KINDS = ['person', 'event', 'place', 'battle', 'date', 'term', 'book', 'author'] as const;

const cleanSource = (s: Source): Source => {
  const o: Source = { title: s.title.trim() };
  if (s.page?.trim()) o.page = s.page.trim();
  if (s.url?.trim()) o.url = s.url.trim();
  if (s.bookId?.trim()) o.bookId = s.bookId.trim();
  return o;
};
const blankSource = (): Source => ({ title: '', page: '', url: '', bookId: '' });

function SourceFields({ s, onChange, tid }: { s: Source; onChange: (s: Source) => void; tid: string }) {
  const { t } = useI18n();
  return (
    <span className="grid grid-cols-4 gap-1 col-span-2">
      <input data-testid={`${tid}-stitle`} className={inp} placeholder={t('ed_src_title')} value={s.title} onChange={(e) => onChange({ ...s, title: e.target.value })} />
      <input data-testid={`${tid}-spage`} className={inp} placeholder={t('ed_src_page')} value={s.page ?? ''} onChange={(e) => onChange({ ...s, page: e.target.value })} />
      <input data-testid={`${tid}-sbook`} className={inp} placeholder={t('ed_src_book')} value={s.bookId ?? ''} onChange={(e) => onChange({ ...s, bookId: e.target.value })} />
      <input data-testid={`${tid}-surl`} className={inp} placeholder="https://" value={s.url ?? ''} onChange={(e) => onChange({ ...s, url: e.target.value })} />
    </span>
  );
}

async function send(url: string, method: string, body: unknown): Promise<{ ok: boolean; error?: string }> {
  const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  return { ok: r.ok, error: j.error };
}

/** Create or edit an encyclopedia entry by hand: kind, title, aliases, definition, claims with sources, dates. */
const REL_KINDS = ['teacher_of', 'student_of', 'took_place_in', 'participated_in', 'wrote', 'about', 'same_as'] as const;

export function EntryEditor({ entry, others = [], onSaved, onCancel }: { entry?: EntryDraft; others?: { id: string; title: string }[]; onSaved: () => void; onCancel?: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState(entry?.kind ?? 'term');
  const [title, setTitle] = useState(entry?.title ?? '');
  const [aliases, setAliases] = useState((entry?.aliases ?? []).join('، '));
  const [summary, setSummary] = useState(entry?.summary ?? '');
  const [claims, setClaims] = useState<Claim[]>(entry?.claims?.length ? entry.claims : [{ kind: 'fact', text: '', sources: [blankSource()] }]);
  const [dates, setDates] = useState(entry?.dates ?? []);
  const [relations, setRelations] = useState(entry?.relations ?? []);
  const [msg, setMsg] = useState<string | null>(null);
  const setClaim = (i: number, c: Claim) => setClaims(claims.map((x, j) => (j === i ? c : x)));
  const save = async () => {
    const body = {
      kind, title, summary,
      aliases: aliases.split(/[،,]/).map((a) => a.trim()).filter(Boolean),
      claims: claims.filter((c) => c.text.trim() || c.sources.some((s) => s.title.trim())).map((c) => ({ ...(c.id ? { id: c.id } : { id: `c${Math.random().toString(36).slice(2, 9)}` }), kind: c.kind, text: c.text, sources: c.sources.filter((s) => s.title.trim()).map(cleanSource) })),
      relations: relations.filter((r) => r.entryId),
      dates: dates.filter((d) => d.label.trim()).map((d) => ({ label: d.label, hijri: d.hijri || null, gregorian: d.gregorian || null, source: cleanSource(d.source) })),
    };
    const r = entry?.id ? await send(`/api/admin/encyclopedia/${entry.id}`, 'PUT', body) : await send('/api/admin/encyclopedia', 'POST', body);
    if (!r.ok) { setMsg(r.error || t('enc_error')); return; }
    setMsg(t('enc_done'));
    onSaved();
  };
  return (
    <div data-testid="entry-editor" className="space-y-2 border rounded-lg p-3 border-[#E4E6E1] dark:border-[#243530]">
      <h4 className="font-bold text-sm">{entry?.id ? t('ed_entry_edit') : t('ed_entry_new')}</h4>
      <div className="grid grid-cols-2 gap-2">
        <input data-testid="ee-title" className={inp} placeholder={t('enc_title_ph')} value={title} onChange={(e) => setTitle(e.target.value)} />
        <select data-testid="ee-kind" className={inp} value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k} value={k}>{t(`enc_kind_${k}` as never)}</option>)}</select>
        <input data-testid="ee-aliases" className={`${inp} col-span-2`} placeholder={t('ed_aliases')} value={aliases} onChange={(e) => setAliases(e.target.value)} />
        <textarea data-testid="ee-summary" className={`${inp} col-span-2`} placeholder={t('ed_summary')} value={summary} onChange={(e) => setSummary(e.target.value)} />
      </div>
      {claims.map((c, i) => (
        <div key={i} data-testid="ee-claim" className="grid grid-cols-2 gap-1 border-t pt-1">
          <select data-testid="ee-claim-kind" className={inp} value={c.kind} onChange={(e) => setClaim(i, { ...c, kind: e.target.value })}>
            {['fact', 'opinion', 'disputed'].map((k) => <option key={k} value={k}>{t(`ed_claim_${k}` as never)}</option>)}
          </select>
          <button type="button" className={btn} onClick={() => setClaims(claims.filter((_, j) => j !== i))}>{t('ed_remove')}</button>
          <textarea data-testid="ee-claim-text" className={`${inp} col-span-2`} placeholder={t('ed_claim_text')} value={c.text} onChange={(e) => setClaim(i, { ...c, text: e.target.value })} />
          <SourceFields tid="ee-claim" s={c.sources[0] ?? blankSource()} onChange={(s) => setClaim(i, { ...c, sources: [s] })} />
        </div>
      ))}
      <button type="button" data-testid="ee-add-claim" className={btn} onClick={() => setClaims([...claims, { kind: 'fact', text: '', sources: [blankSource()] }])}>{t('ed_add_claim')}</button>
      {dates.map((d, i) => (
        <div key={i} data-testid="ee-date" className="grid grid-cols-3 gap-1 border-t pt-1">
          <input className={inp} placeholder={t('ed_date_label')} value={d.label} onChange={(e) => setDates(dates.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
          <input className={inp} placeholder={t('ed_date_hijri')} value={d.hijri ?? ''} onChange={(e) => setDates(dates.map((x, j) => (j === i ? { ...x, hijri: e.target.value } : x)))} />
          <input className={inp} placeholder={t('ed_date_greg')} value={d.gregorian ?? ''} onChange={(e) => setDates(dates.map((x, j) => (j === i ? { ...x, gregorian: e.target.value } : x)))} />
          <SourceFields tid="ee-date" s={d.source} onChange={(s) => setDates(dates.map((x, j) => (j === i ? { ...x, source: s } : x)))} />
          <button type="button" className={btn} onClick={() => setDates(dates.filter((_, j) => j !== i))}>{t('ed_remove')}</button>
        </div>
      ))}
      <button type="button" className={btn} onClick={() => setDates([...dates, { label: '', hijri: '', gregorian: '', source: blankSource() }])}>{t('ed_add_date')}</button>
      {relations.map((r, i) => (
        <div key={i} data-testid="ee-relation" className="grid grid-cols-3 gap-1 border-t pt-1">
          <select data-testid="ee-rel-target" className={inp} value={r.entryId} onChange={(e) => setRelations(relations.map((x, j) => (j === i ? { ...x, entryId: e.target.value } : x)))}>
            <option value="">{t('ed_rel_pick')}</option>
            {others.filter((o) => o.id !== entry?.id).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
          </select>
          <select data-testid="ee-rel-kind" className={inp} value={r.kind} onChange={(e) => setRelations(relations.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))}>
            {REL_KINDS.map((k) => <option key={k} value={k}>{t(`ed_rel_${k}` as never)}</option>)}
          </select>
          <button type="button" className={btn} onClick={() => setRelations(relations.filter((_, j) => j !== i))}>{t('ed_remove')}</button>
        </div>
      ))}
      <button type="button" data-testid="ee-add-relation" className={btn} onClick={() => setRelations([...relations, { entryId: '', kind: 'about' }])}>{t('ed_add_relation')}</button>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('ed_entry_note')}</p>
      <div className="flex gap-2">
        <button type="button" data-testid="ee-save" className={btn} onClick={() => void save()}>{t('ed_save')}</button>
        {onCancel && <button type="button" className={btn} onClick={onCancel}>{t('ed_cancel')}</button>}
      </div>
      {msg && <p data-testid="ee-msg" role="status" className="text-xs">{msg}</p>}
    </div>
  );
}

/** One question: multiple choice or essay, always with a source. */
export function QuestionForm({ q, onSubmit, onCancel }: { q?: QuestionDraft; onSubmit: (q: QuestionDraft) => Promise<string | null>; onCancel?: () => void }) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'mcq' | 'essay'>(q?.kind ?? 'mcq');
  const [prompt, setPrompt] = useState(q?.prompt ?? '');
  const [choices, setChoices] = useState((q?.choices ?? []).join('\n'));
  const [answer, setAnswer] = useState(String(q?.answerIndex ?? 0));
  const [model, setModel] = useState(q?.modelAnswer ?? '');
  const [src, setSrc] = useState<Source>(q?.sources?.[0] ?? blankSource());
  const [msg, setMsg] = useState<string | null>(null);
  const go = async () => {
    const out: QuestionDraft = { kind, prompt, sources: [cleanSource(src)] };
    if (kind === 'mcq') { out.choices = choices.split('\n').map((x) => x.trim()).filter(Boolean); out.answerIndex = Number(answer); } else out.modelAnswer = model;
    const err = await onSubmit(out);
    setMsg(err);
  };
  return (
    <div data-testid="question-form" className="grid grid-cols-2 gap-1 border rounded p-2 border-[#E4E6E1] dark:border-[#243530]">
      <select data-testid="qf-kind" className={inp} value={kind} onChange={(e) => setKind(e.target.value as 'mcq' | 'essay')}>
        <option value="mcq">{t('ed_q_mcq')}</option><option value="essay">{t('ed_q_essay')}</option>
      </select>
      <input data-testid="qf-prompt" className={inp} placeholder={t('acd_f_prompt')} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      {kind === 'mcq' ? (
        <>
          <textarea data-testid="qf-choices" className={inp} placeholder={t('acd_f_choices')} value={choices} onChange={(e) => setChoices(e.target.value)} />
          <input data-testid="qf-answer" className={inp} type="number" min={0} value={answer} onChange={(e) => setAnswer(e.target.value)} />
        </>
      ) : (
        <textarea data-testid="qf-model" className={`${inp} col-span-2`} placeholder={t('ed_q_model')} value={model} onChange={(e) => setModel(e.target.value)} />
      )}
      <SourceFields tid="qf" s={src} onChange={setSrc} />
      <div className="flex gap-2 col-span-2">
        <button type="button" data-testid="qf-save" className={btn} onClick={() => void go()}>{t('ed_save')}</button>
        {onCancel && <button type="button" className={btn} onClick={onCancel}>{t('ed_cancel')}</button>}
      </div>
      {msg && <p data-testid="qf-msg" role="alert" className="text-xs col-span-2">{msg}</p>}
    </div>
  );
}

function LessonForm({ l, onSubmit, onCancel }: { l?: LessonDraft; onSubmit: (l: LessonDraft) => Promise<string | null>; onCancel?: () => void }) {
  const { t } = useI18n();
  const [title, setTitle] = useState(l?.title ?? '');
  const [body, setBody] = useState(l?.body ?? '');
  const [src, setSrc] = useState<Source>(l?.sources?.[0] ?? blankSource());
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div data-testid="lesson-form" className="grid grid-cols-2 gap-1 border rounded p-2 border-[#E4E6E1] dark:border-[#243530]">
      <input data-testid="lf-title" className={`${inp} col-span-2`} placeholder={t('acd_f_lesson')} value={title} onChange={(e) => setTitle(e.target.value)} />
      <textarea data-testid="lf-body" className={`${inp} col-span-2`} placeholder={t('acd_f_body')} value={body} onChange={(e) => setBody(e.target.value)} />
      <SourceFields tid="lf" s={src} onChange={setSrc} />
      <div className="flex gap-2 col-span-2">
        <button type="button" data-testid="lf-save" className={btn} onClick={() => void onSubmit({ title, body, sources: [cleanSource(src)] }).then(setMsg)}>{t('ed_save')}</button>
        {onCancel && <button type="button" className={btn} onClick={onCancel}>{t('ed_cancel')}</button>}
      </div>
      {msg && <p data-testid="lf-msg" role="alert" className="text-xs col-span-2">{msg}</p>}
    </div>
  );
}

export interface EditableCourse {
  id: string; title: string; description: string;
  lessons: LessonDraft[];
  questions: (QuestionDraft & { status: string })[];
}

/** Edit one existing course: rename, lessons (add, edit, move, remove), questions (add, edit, remove). */
export function CourseEditor({ course, onChanged }: { course: EditableCourse; onChanged: () => void }) {
  const { t } = useI18n();
  const [title, setTitle] = useState(course.title);
  const [desc, setDesc] = useState(course.description);
  const [editLesson, setEditLesson] = useState<string | null>(null);
  const [editQ, setEditQ] = useState<string | null>(null);
  const [addL, setAddL] = useState(false);
  const [addQ, setAddQ] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const edit = async (op: Record<string, unknown>): Promise<string | null> => {
    const r = await send(`/api/admin/academy/courses/${course.id}/edit`, 'POST', op);
    if (!r.ok) { setMsg(r.error || t('enc_error')); return r.error || t('enc_error'); }
    setMsg(t('enc_done')); onChanged(); return null;
  };
  return (
    <div data-testid="course-editor" className="space-y-2 border-t pt-2">
      <div className="grid grid-cols-2 gap-1">
        <input data-testid="ce-title" className={inp} value={title} onChange={(e) => setTitle(e.target.value)} />
        <input data-testid="ce-desc" className={inp} placeholder={t('ed_course_desc')} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </div>
      <button type="button" data-testid="ce-save" className={btn} onClick={() => void edit({ op: 'update-course', title, description: desc })}>{t('ed_save_course')}</button>
      <h5 className="font-bold text-xs">{t('ed_lessons')}</h5>
      {course.lessons.map((l, i) => (
        <div key={l.id} data-testid="ce-lesson" className="text-xs space-y-1">
          {editLesson === l.id ? (
            <LessonForm l={l} onCancel={() => setEditLesson(null)} onSubmit={async (v) => { const e = await edit({ op: 'update-lesson', id: l.id, title: v.title, body: v.body, sources: v.sources }); if (!e) setEditLesson(null); return e; }} />
          ) : (
            <div className="flex gap-1 items-center"><span className="flex-1">{i + 1}. {l.title}</span>
              <button type="button" data-testid="ce-lesson-edit" className={btn} onClick={() => setEditLesson(l.id ?? null)}>{t('ed_edit')}</button>
              <button type="button" data-testid="ce-lesson-up" className={btn} disabled={i === 0} onClick={() => void edit({ op: 'move-lesson', id: l.id, to: i - 1 })}>↑</button>
              <button type="button" data-testid="ce-lesson-down" className={btn} disabled={i === course.lessons.length - 1} onClick={() => void edit({ op: 'move-lesson', id: l.id, to: i + 1 })}>↓</button>
              <button type="button" data-testid="ce-lesson-del" className={btn} onClick={() => void edit({ op: 'remove-lesson', id: l.id })}>{t('ed_remove')}</button></div>
          )}
        </div>
      ))}
      {addL ? <LessonForm onCancel={() => setAddL(false)} onSubmit={async (v) => { const e = await edit({ op: 'add-lesson', lesson: v }); if (!e) setAddL(false); return e; }} />
        : <button type="button" data-testid="ce-add-lesson" className={btn} onClick={() => setAddL(true)}>{t('ed_add_lesson')}</button>}
      <h5 className="font-bold text-xs">{t('ed_questions')}</h5>
      {course.questions.map((q) => (
        <div key={q.id} data-testid="ce-question" className="text-xs space-y-1">
          {editQ === q.id ? (
            <QuestionForm q={q} onCancel={() => setEditQ(null)} onSubmit={async (v) => { const e = await edit({ op: 'update-question', id: q.id, patch: v }); if (!e) setEditQ(null); return e; }} />
          ) : (
            <div className="flex gap-1 items-center"><span className="flex-1">[{q.kind === 'essay' ? t('ed_q_essay') : t('ed_q_mcq')} · {t(q.status === 'approved' ? 'enc_state_verified' : 'enc_state_draft')}] {q.prompt}</span>
              <button type="button" data-testid="ce-q-edit" className={btn} onClick={() => setEditQ(q.id ?? null)}>{t('ed_edit')}</button>
              <button type="button" data-testid="ce-q-del" className={btn} onClick={() => void edit({ op: 'remove-question', id: q.id })}>{t('ed_remove')}</button></div>
          )}
        </div>
      ))}
      {addQ ? <QuestionForm onCancel={() => setAddQ(false)} onSubmit={async (v) => { const e = await edit({ op: 'add-question', question: v }); if (!e) setAddQ(false); return e; }} />
        : <button type="button" data-testid="ce-add-question" className={btn} onClick={() => setAddQ(true)}>{t('ed_add_question')}</button>}
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('ed_q_note')}</p>
      {msg && <p data-testid="ce-msg" role="status" className="text-xs">{msg}</p>}
    </div>
  );
}
