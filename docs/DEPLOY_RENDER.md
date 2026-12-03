# Free test deployment on Render (no card)

Facts checked against Render's docs (render.com/docs/free, render.com/docs/docker) on 2026-11-29: free web service, 0.1 CPU and 512 MB RAM, spins down after 15 minutes idle (about 1 minute to wake), ephemeral filesystem (no persistent disk on free), 750 free instance hours per month, no payment method needed (without one Render suspends free services if bandwidth or build minutes run out instead of billing).

What this means for the app: user data and stories live in Firestore and survive. Local files (uploaded books, media, local registry and quota counters) are lost on every spin-down or redeploy; the starter library is re-indexed on start. MP4 export is very slow on 0.1 CPU. This is a test setup, not production.

Owner steps (his account, his key, nothing secret goes through chat): see DEPLOY_RENDER_AR.md. Config: render.yaml (Blueprint) with `sync: false` for GEMINI_API_KEY. The Dockerfile reads PORT from the host. Not verified: Docker build and Render deploy have not been run (no Docker here).
