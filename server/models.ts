// أسماء موديلات Gemini في مكان واحد. غيّرها من .env بدون تعديل الكود.
export const MODELS = {
  text: process.env.GEMINI_MODEL_TEXT || 'gemini-4-hydrogen',
  tts: process.env.GEMINI_MODEL_TTS || 'gemini-3.8-flash-lite-tts',
  embedding: process.env.GEMINI_MODEL_EMBEDDING || 'gemini-embedding-2',
};

// موديلات احتياطية للنص تُجرَّب بالترتيب لو حصة الموديل الأساسي خلصت (تأكدت أنها متاحة بمفتاحه)
export const MODEL_FALLBACKS = (process.env.GEMINI_MODEL_FALLBACKS || 'gemini-3.5-flash,gemini-3.1-flash-lite')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
