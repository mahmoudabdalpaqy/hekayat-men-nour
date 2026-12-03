See README_AR.md (Arabic run instructions) and NOTICE.md (licenses).


# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/a801f5ff-554b-45b0-add7-6926a30738c4

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Demo mode (V5.2, local only)
Try the whole UI without Google or Firebase: `npm ci && npm run demo`, then open http://127.0.0.1:3100 and press the sign-in button. A fake admin user is used, data lives in your browser (localStorage), the server listens on 127.0.0.1 only, and `DEMO_MODE=1` is refused when `NODE_ENV=production`. The normal build never contains the demo code paths (they are swapped in only by `vite build --mode demo`). Not available in demo: Gemini features without `GEMINI_API_KEY`, server-side story verification/approval (needs trusted Firestore), Firestore rules.
