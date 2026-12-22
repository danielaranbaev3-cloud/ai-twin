# AI Twin — your 3D AI digital twin (100% free to run)

A website where you scan your face live, then talk face to face with a 3D version of yourself. It answers anything, tutors you and quizzes you out loud.

**Live at:** https://myaitwin.aranbaev.me

**Total cost: $0.** No credit card anywhere, and no credits to run out:
- **GitHub Pages** hosts the site, free.
- **Google Gemini** is the AI brain. Each person uses their own free key from Google AI Studio, so nobody else's chatting counts against yours.

## What it does
- **Live 3D face scan**: your camera tracks 478 points on your face. You're coached through 8 poses, and they become your twin's real expressions.
- **3D head**: it blinks with your real eyelids, its jaw drops when it talks, and the head turns and nods.
- **Hands-free conversation**: tap "Start talking" once and just talk. It answers out loud with lip-sync, then listens again.
- **Your own voice (free)**: your voice recordings clone your voice right on your device (Kyutai Pocket TTS). It's a one-time download of about 165 MB, then it's cached.
- **Study Mode**: practice tests, flashcards and spoken quizzes from photos, PDFs or notes.
- **Privacy**: your face scan, voice recordings and AI key stay on your device. Delete them any time in Settings.

## First run (on each phone or computer)
1. Get a free AI key: go to https://aistudio.google.com/apikey, sign in, click **Create API key** and copy it. Don't add billing.
2. Open https://myaitwin.aranbaev.me and sign up.
3. Go to **Settings → AI connection**, paste the key, and tap **Test my key**.
4. Tap **Create My AI** and do the live face scan in good light.
5. Go to **My AI Twin**, tap **Start talking** and talk.

Your scan and key are saved on that device only, so do steps 2–4 on each device you use.
On iPhone, if talking doesn't work, turn on **Settings → General → Keyboard → Enable Dictation**.

## How it's hosted
- The repo `danielaranbaev3-cloud/ai-twin` serves the `docs/` folder with GitHub Pages (branch `main`).
- `docs/CNAME` holds `myaitwin.aranbaev.me`. GoDaddy has a CNAME record `myaitwin` → `danielaranbaev3-cloud.github.io`.
- To update the site, upload changed files into `docs/` on GitHub. It goes live in about a minute.

## Good to know about the free AI
- Google's free tier limits requests per minute and per day. If you hit the limit, your twin tells you; wait a minute, or until the next day.
- On the free tier, Google may use conversations to improve its products. Don't tell your twin anything private.

## Files (in `docs/`)
- `index.html`, `style.css`, `app.js`: the app. It talks to Gemini directly from your browser.
- `head3d.js`: the 3D head (three.js). `mesh-data.js`: the face-mesh triangles.
- `scan.js`: the live face scan (MediaPipe). three.js, MediaPipe and the face models load from jsDelivr and Google's servers.
- `myvoice.js` and `vendor/pocket-tts-fast/`: on-device voice cloning (pocket-tts-fast, MIT; Pocket TTS model weights © Kyutai, ONNX export by KevinAHM, both CC-BY-4.0).
- `coi-serviceworker.min.js`: turns on the browser setting the voice engine needs for speed (MIT).
