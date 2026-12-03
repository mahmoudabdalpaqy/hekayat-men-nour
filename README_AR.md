# حكايات من نور: تعليمات التشغيل

تطبيق ويب (React + Express + Gemini). الواجهة عربي/إنجليزي. الأنبياء والصحابة ممنوع تصويرهم في أي صورة أو فيديو، والمنع مفروض في الكود (server/depictionPolicy.ts) وبالمراجعة اليدوية.

## المتطلبات
- Node.js 24 (مطلوب: `>=24.12.0 <25`، حزم Firebase 13.4 تطلبه). فحص engines شغال ولا يتم تجاوزه.
- ffmpeg (لتصدير الفيديو) وخط Noto Sans Arabic (للترجمة المحروقة)
- مفتاح Gemini مجاني من https://aistudio.google.com/apikey

## التشغيل
1. `npm install --legacy-peer-deps`
2. انسخ `.env.example` إلى `.env.local` وعدّل: `GEMINI_API_KEY`. لا تشارك الملف مع أحد.
3. للتجربة: `npm run dev`. للإنتاج: `npm run build` ثم `npm start`. العنوان الافتراضي http://localhost:3000
4. تسجيل الدخول بحساب Google عبر Firebase. لو استخدمت دومين غير localhost، أضفه في Firebase Console تحت Authentication ثم Authorized domains. ملف `firebase-applet-config.json` فيه مفاتيح الواجهة العامة لمشروع Firebase الحالي (مش أسرار)، وبدّلها بمشروعك لو حبيت.
5. الاختبارات (الأعداد من تشغيل فعلي في نسخة نظيفة، Node 24.22.3):
   - `npm test`: يبني `dist/` أولاً تلقائياً (pretest) ثم يشغل 68 اختباراً: 68 نجح، 0 فشل.
   - `npm run test:rules`: اختبارات قواعد Firestore على Firebase Emulator (يحتاج Java 21 أو أحدث وإنترنت أول مرة): 31 اختباراً، 31 نجح، 0 فشل.
   - `npm run lint`: فحص TypeScript بدون أخطاء.
6. أول مدير: الصلاحية تتحدد من مستند Firestore باسم `admins/<uid>` (تقرؤه القواعد والخادم معاً). أنشئ أول مستند مرة واحدة من Firebase Console: مجموعة `admins`، رقم المستند = uid حسابك، وحقل `uid`. لا يوجد بريد ثابت في الكود. `BOOTSTRAP_ADMIN_EMAIL` اختياري ويعمل على الخادم فقط.
7. ملاحظة Node: كل شيء اتجرب على Node 24.22.3 (`npm ci` عادي من غير `--ignore-scripts`). في بيئة ذاكرتها 2GB تحميل حزمة GPU الخاصة بـonnxruntime يتقتل، فاستخدم `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`. تحذيرات متبقية موثقة في docs/V4_FINAL_AUDIT_FIXES.md.

## تنبيهات
- حصة Gemini المجانية محدودة لكل نموذج. التطبيق يجرب بدائل تلقائياً عند الوصول للحد.
- خلف nginx أو Caddy ضع `TRUST_PROXY=1`.
- المراجع والتراخيص في `NOTICE.md`. نصوص OpenITI بترخيص CC BY-SA وعبارة غير تجاري، ونص المصحف من Quran.com بشروطهم (الإسناد وعدم التعديل).
- لا يوجد نشر تلقائي. الاعتماد البشري مطلوب قبل أي نشر.

## تشغيل بنقرة واحدة على ويندوز (من غير تثبيت)

- `Start-Demo.bat`: تجربة سريعة بدخول وهمي ومن غير مفاتيح. بيفتح في نافذة تطبيق على جهازك بس.
- `Start-Hekayat.bat`: النسخة الكاملة. بيسألك مرة واحدة عن مفتاح Gemini (واختياريا ملف service account بتاع Firebase) ويحفظهم في ملف `.env` على جهازك بس.

أول مرة محتاجة إنترنت وبتاخد كام دقيقة: بينزّل Node المحمول (بعد فحص الـchecksum) وffmpeg للنسخة الكاملة، ويثبّت المكتبات، ويبني الواجهة لو فولدر `dist/` مش موجود (يعني لو نزّلت المشروع من GitHub). الخطوات بالتفصيل: `docs/RUN_ON_PC_AR.md`.
الحالة: اتجرّب على لينكس بس (نفس الخطوات عن طريق `start.sh`). ملفات `.bat` و`.ps1` لسه ما اتجرّبتش على ويندوز.
