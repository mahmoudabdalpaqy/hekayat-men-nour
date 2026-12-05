/** Admin dashboard counts for content that needs a human (mandate 16): shares, reports, encyclopedia, academy. Counts only. */
import type { SharingStore } from './sharingStore.ts';
import type { EncyclopediaStore } from './encyclopedia.ts';
import type { AcademyStore } from './academy.ts';

export function buildContentSummary(sharing: SharingStore, encyclopedia: EncyclopediaStore, academy: AcademyStore) {
  const shares: Record<string, number> = {};
  for (const r of sharing.listForReview()) shares[r.state] = (shares[r.state] ?? 0) + 1;
  const enc: Record<string, number> = {};
  for (const e of encyclopedia.list()) enc[e.verification] = (enc[e.verification] ?? 0) + 1;
  const courses = academy.courses();
  const qs = courses.flatMap((c) => c.questions);
  return {
    shares: { byState: shares, openReports: sharing.openReports().length },
    encyclopedia: { byState: enc, total: Object.values(enc).reduce((a, b) => a + b, 0) },
    academy: { courses: courses.length, questionsDraft: qs.filter((q) => q.status === 'draft').length, questionsApproved: qs.filter((q) => q.status === 'approved').length },
  };
}
