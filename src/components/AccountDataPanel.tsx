import { useState } from 'react';
import { authFetch } from '../lib/apiClient';
import { useAuth } from '../contexts/AuthContext';

const PHRASE = 'DELETE MY ACCOUNT'; // must match the server's DELETE_CONFIRM_PHRASE

/** Export my data / delete my account. Deleting needs the account email and the exact phrase; the server checks both again. */
export function AccountDataPanel() {
  const { user, isAdmin, logout } = useAuth();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [phrase, setPhrase] = useState('');

  const exportData = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await authFetch('/api/account/export');
      if (!r.ok) throw new Error(String(r.status));
      const blob = await r.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'hekayat-account-export.json'; a.click();
      URL.revokeObjectURL(a.href);
      setMsg('نزّلنا ملف بياناتك. فيه المسودات والقصص وقوائم الملفات والكتب. ملفات الكتب والصوت والفيديو نفسها غير مضمنة: نزّلها من التطبيق قبل الحذف.');
    } catch { setMsg('تعذّر تجهيز الملف. أعد المحاولة.'); } finally { setBusy(false); }
  };

  const deleteAccount = async () => {
    if (!window.confirm('سيُحذف كل ما في حسابك على الخادم نهائيا: الكتب والملفات والمسودات والقصص. لا يمكن التراجع. متأكد؟')) return;
    setBusy(true); setMsg(null);
    try {
      const r = await authFetch('/api/account', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: phrase, email }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg(j.error || 'تعذّر الحذف.'); return; }
      setMsg('حُذفت بيانات حسابك من الخادم. حساب الدخول (جوجل) نفسه لا نحذفه نحن؛ يمكنك حذفه من إعدادات حساب جوجل. وجهازك يحتفظ بنسخ مسودات خاصة به: لمسحها افتح إعدادات المتصفح، ثم بيانات الموقع، واحذف بيانات هذا الموقع.');
      setTimeout(() => { void logout(); }, 4000);
    } catch { setMsg('تعذّر الحذف. لم يُحذف شيء مؤكد. أعد المحاولة.'); } finally { setBusy(false); }
  };

  return (
    <section dir="rtl" data-testid="account-data" className="rounded-2xl border border-[#D8DDD7] p-4 space-y-3 dark:border-[#2A3A35]">
      <h3 className="font-bold">بياناتي وحذف الحساب</h3>
      <p className="text-sm">يمكنك تنزيل نسخة من بياناتك على الخادم، أو حذف حسابك وكل بياناته. نوصي بالتنزيل أولا.</p>
      <button type="button" disabled={busy} onClick={() => void exportData()} data-testid="account-export" className="rounded-lg border border-[#0D5C46] px-4 py-2 text-sm">نزّل بياناتي</button>
      {isAdmin ? (
        <p className="text-sm text-amber-900">حساب المدير لا يُحذف من هنا.</p>
      ) : (
        <div className="space-y-2 border-t pt-3">
          <p className="text-sm font-semibold text-red-800">حذف الحساب (لا رجعة فيه)</p>
          <input dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={user?.email ?? 'email'} data-testid="account-email" className="w-full rounded-lg border px-3 py-2 text-sm" />
          <input dir="ltr" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={PHRASE} data-testid="account-phrase" className="w-full rounded-lg border px-3 py-2 text-sm" />
          <button type="button" disabled={busy || phrase !== PHRASE || !email} onClick={() => void deleteAccount()} data-testid="account-delete" className="rounded-lg border border-red-400 px-4 py-2 text-sm text-red-800 disabled:opacity-40">احذف حسابي وبياناتي</button>
        </div>
      )}
      {msg && <p role="status" data-testid="account-msg" className="text-sm">{msg}</p>}
    </section>
  );
}
