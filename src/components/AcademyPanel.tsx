import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { authFetch } from '../lib/apiClient';
import { CourseEditor, type EditableCourse } from './ContentEditors';

interface Source { title: string; page?: string; url?: string; bookId?: string }
interface Lesson { id: string; title: string; body: string; sources: Source[] }
interface LQuestion { id: string; kind: 'mcq' | 'essay'; prompt: string; choices?: string[]; sources: Source[] }
interface LCourse { id: string; title: string; description: string; lessons: Lesson[]; questions: LQuestion[] }
interface AQuestion extends LQuestion { status: 'draft' | 'approved'; origin: string; createdBy: string }
interface ACourse extends Omit<LCourse, 'questions'> { questions: AQuestion[] }
interface Grade { attempt: { score: number; total: number }; results: { id: string; correct: boolean; answerIndex: number }[]; essays: { id: string; modelAnswer: string }[] }
interface Attempt { courseId: string; at: string; score: number; total: number }
interface Card { id: string; front: string; back: string; sources: Source[] }
interface CardReview { box: number; due: string }

const box = 'border border-[#E4E6E1] dark:border-[#243530] rounded-xl p-4 bg-white dark:bg-[#16211E] space-y-3 text-sm';
const inp = 'rounded border border-[#E4E6E1] dark:border-[#243530] bg-transparent px-2 py-1 text-xs';
const btn = 'rounded border border-[#E4E6E1] dark:border-[#243530] px-3 py-1 text-xs font-bold';
const Src = ({ s }: { s: Source }) => {
  const label = `${s.title}${s.page ? ` · ${s.page}` : ''}`;
  return s.url ? <a className="underline" href={s.url} target="_blank" rel="noreferrer">{label}</a> : <span>{label}</span>;
};

/** Learner side: lessons with their sources, a quiz graded on the server, review flashcards and saved results. */
export function AcademyPanel() {
  const { t } = useI18n();
  const [courses, setCourses] = useState<LCourse[]>([]);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [grade, setGrade] = useState<Grade | null>(null);
  const [flipped, setFlipped] = useState<string | null>(null);
  const [scheduled, setScheduled] = useState(0);
  const [nextDue, setNextDue] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [a, b, c] = await Promise.all([authFetch('/api/academy/courses'), authFetch('/api/academy/progress'), authFetch('/api/academy/flashcards')]);
    if (a.ok) setCourses(((await a.json()) as { courses: LCourse[] }).courses);
    if (b.ok) setAttempts(((await b.json()) as { attempts: Attempt[] }).attempts);
    if (c.ok) { const j = (await c.json()) as { cards: Card[]; scheduled?: number }; setCards(j.cards); setScheduled(j.scheduled ?? 0); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const submit = async (id: string) => {
    setMsg(null);
    const r = await authFetch(`/api/academy/courses/${id}/attempt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) });
    const j = (await r.json().catch(() => ({}))) as Grade & { error?: string };
    if (!r.ok) { setMsg(j.error || t('enc_error')); return; }
    setGrade(j); await load();
  };
  const review = async (id: string, remembered: boolean) => {
    const r = await authFetch(`/api/academy/flashcards/${id}/review`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ remembered }) });
    if (r.ok) setNextDue(((await r.json()) as CardReview).due);
    setFlipped(null); await load();
  };
  const course = courses.find((c) => c.id === open);
  return (
    <section data-testid="academy-panel" className={box}>
      <h3 className="text-lg font-bold">{t('acd_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('acd_intro')}</p>
      {courses.length === 0 && <p data-testid="acd-empty" className="text-xs">{t('acd_empty')}</p>}
      {courses.map((c) => <button key={c.id} data-testid="acd-course" className={btn} onClick={() => { setOpen(c.id); setGrade(null); setAnswers({}); }}>{c.title}</button>)}
      {course && (
        <div data-testid="acd-open" className="space-y-2 border-t pt-2">
          {course.lessons.map((l) => (
            <article key={l.id} data-testid="acd-lesson"><h4 className="font-bold">{l.title}</h4><p>{l.body}</p><p className="text-xs">{l.sources.map((s, i) => <span key={i}><Src s={s} /> </span>)}</p></article>
          ))}
          {course.questions.filter((q) => q.kind === 'mcq').map((q) => (
            <fieldset key={q.id} data-testid="acd-question" className="space-y-1"><legend className="font-bold">{q.prompt}</legend>
              {(q.choices ?? []).map((ch, i) => <label key={i} className="block"><input type="radio" name={q.id} data-testid="acd-choice" checked={answers[q.id] === i} onChange={() => setAnswers({ ...answers, [q.id]: i })} /> {ch}</label>)}
              <p className="text-xs">{q.sources.map((s, i) => <span key={i}><Src s={s} /> </span>)}</p>
            </fieldset>
          ))}
          {course.questions.filter((q) => q.kind === 'essay').map((q) => (
            <div key={q.id} data-testid="acd-essay" className="text-xs"><b>{q.prompt}</b> <span>{t('acd_essay_note')}</span> <span>{q.sources.map((s, i) => <span key={i}><Src s={s} /> </span>)}</span></div>
          ))}
          <button data-testid="acd-submit" className={btn} onClick={() => void submit(course.id)}>{t('acd_submit')}</button>
          {msg && <p data-testid="acd-msg" className="text-xs">{msg}</p>}
          {grade && <p data-testid="acd-score" className="font-bold">{t('acd_score')}: {grade.attempt.score}/{grade.attempt.total}</p>}
          {grade && grade.essays.map((e) => <p key={e.id} data-testid="acd-essay-model" className="text-xs">{t('acd_model_answer')}: {e.modelAnswer}</p>)}
        </div>
      )}
      <div>
        <h4 className="font-bold">{t('acd_progress')}</h4>
        <ul data-testid="acd-progress" className="text-xs list-disc ps-5">{attempts.map((a, i) => <li key={i}>{courses.find((c) => c.id === a.courseId)?.title ?? a.courseId}: {a.score}/{a.total}</li>)}</ul>
      </div>
      <div>
        <h4 className="font-bold">{t('acd_cards')}</h4>
        <p data-testid="acd-due" className="text-xs">{t('acd_due')}: {cards.length} · {t('acd_scheduled')}: {scheduled}{nextDue ? ` · ${new Date(nextDue).toLocaleDateString()}` : ''}</p>
        {cards.length === 0 && <p className="text-xs">{t('enc_empty')}</p>}
        {cards.map((c) => (
          <div key={c.id} className="my-1">
            <button data-testid="acd-card" className={`${btn} block w-full text-start`} onClick={() => setFlipped(flipped === c.id ? null : c.id)}>
              {flipped === c.id ? <span>{c.back} <small>({c.sources.map((s) => s.title).join('، ')})</small></span> : c.front}
            </button>
            {flipped === c.id && (
              <span className="flex gap-2 mt-1">
                <button data-testid="acd-remembered" className={btn} onClick={() => void review(c.id, true)}>{t('acd_review_remembered')}</button>
                <button data-testid="acd-forgot" className={btn} onClick={() => void review(c.id, false)}>{t('acd_review_forgot')}</button>
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Admin side: build a course with one sourced lesson and one question, and approve questions someone else wrote. */
export function AdminAcademyPanel() {
  const { t } = useI18n();
  const [courses, setCourses] = useState<ACourse[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [f, setF] = useState({ title: '', lesson: '', body: '', srcTitle: '', srcUrl: '', prompt: '', choices: '', answer: '0' });
  const load = useCallback(async () => {
    const r = await authFetch('/api/admin/academy/courses');
    if (r.ok) setCourses(((await r.json()) as { courses: ACourse[] }).courses);
  }, []);
  useEffect(() => { void load(); }, [load]);
  const call = async (url: string, method: string, body?: unknown) => {
    const r = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    setMsg(r.ok ? t('enc_done') : j.error || t('enc_error'));
    await load();
  };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const source = { title: f.srcTitle, url: f.srcUrl };
  return (
    <section data-testid="admin-academy" className={box}>
      <h3 className="text-lg font-bold">{t('acd_admin_title')}</h3>
      <p className="text-xs text-[#5E6D66] dark:text-[#98ABA3]">{t('acd_admin_intro')}</p>
      <div className="grid grid-cols-2 gap-2">
        <input data-testid="acd-f-title" className={inp} placeholder={t('acd_f_course')} value={f.title} onChange={set('title')} />
        <input data-testid="acd-f-lesson" className={inp} placeholder={t('acd_f_lesson')} value={f.lesson} onChange={set('lesson')} />
        <textarea data-testid="acd-f-body" className={`${inp} col-span-2`} placeholder={t('acd_f_body')} value={f.body} onChange={set('body')} />
        <input data-testid="acd-f-srctitle" className={inp} placeholder={t('acd_f_srctitle')} value={f.srcTitle} onChange={set('srcTitle')} />
        <input data-testid="acd-f-srcurl" className={inp} placeholder="https://" value={f.srcUrl} onChange={set('srcUrl')} />
        <input data-testid="acd-f-prompt" className={`${inp} col-span-2`} placeholder={t('acd_f_prompt')} value={f.prompt} onChange={set('prompt')} />
        <textarea data-testid="acd-f-choices" className={inp} placeholder={t('acd_f_choices')} value={f.choices} onChange={set('choices')} />
        <input data-testid="acd-f-answer" className={inp} type="number" min={0} value={f.answer} onChange={set('answer')} />
      </div>
      <button data-testid="acd-create" className={btn} onClick={() => void call('/api/admin/academy/courses', 'POST', {
        title: f.title, lessons: [{ title: f.lesson, body: f.body, sources: [source] }],
        questions: [{ kind: 'mcq', prompt: f.prompt, choices: f.choices.split('\n').map((x) => x.trim()).filter(Boolean), answerIndex: Number(f.answer), sources: [source] }],
      })}>{t('acd_create')}</button>
      {msg && <p data-testid="acd-admin-msg" role="status" className="text-xs">{msg}</p>}
      {courses.map((c) => (
        <article key={c.id} data-testid="acd-admin-course" className="border-t pt-2 space-y-1">
          <h4 className="font-bold">{c.title}</h4>
          <CourseEditor course={c as unknown as EditableCourse} onChanged={() => void load()} />
          {c.questions.map((q) => (
            <div key={q.id} className="text-xs flex gap-2 items-center"><span data-testid="acd-q-state">[{t(q.status === 'approved' ? 'enc_state_verified' : 'enc_state_draft')}]</span> {q.prompt}
              {q.status !== 'approved' && <button data-testid="acd-approve" className={btn} onClick={() => void call(`/api/admin/academy/courses/${c.id}/questions/${q.id}/approve`, 'POST')}>{t('acd_approve')}</button>}</div>
          ))}
          <button data-testid="acd-delete" className={btn} onClick={() => void call(`/api/admin/academy/courses/${c.id}`, 'DELETE')}>{t('enc_delete')}</button>
        </article>
      ))}
    </section>
  );
}
