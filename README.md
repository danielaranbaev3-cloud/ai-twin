# AI Twin — your 3D AI digital twin (100% free to run)

A website where you scan your face live and then talk face to face with a 3D version of yourself that answers anything, tutors you and quizzes you out loud.

**Total cost: $0.** No credit card is needed anywhere:
- **GitHub** (stores the code): free
- **Netlify** (puts the site online): free plan
- **Google Gemini** (the AI brain): free tier from Google AI Studio

## What it does
- **Live 3D face scan**: your camera tracks 478 points on your face. You're coached through 8 poses, and they become your twin's real expressions.
- **3D head**: your real eyelids close when it blinks, your jaw drops when it talks, and the head turns and nods in 3D.
- **Hands-free conversation**: tap "Start talking" once and just talk. It answers out loud with lip-sync, then listens again.
- **Your own voice (free)**: your voice-training recordings clone your voice right on your device (Kyutai Pocket TTS). It's a one-time download of about 165 MB, then it's cached.
- **Study Mode**: practice tests, flashcards and spoken quizzes from photos, PDFs or notes.
- **Privacy**: the face scan and voice recordings stay on your device. You can delete them any time in Settings.

## Put it online (about 15 minutes, all free)

### 1. Get a free AI key (2 minutes)
1. Go to https://aistudio.google.com/apikey and sign in with your Google account.
2. Click **Create API key** and copy it. Don't add billing. It stays on the free tier.

### 2. Put the code on GitHub
1. On https://github.com, click **New repository**, name it `ai-twin`, and create it.
2. Click **uploading an existing file** and drag in everything from this folder (`public`, `netlify`, `netlify.toml`, `README.md`). Commit.

### 3. Deploy on Netlify (free plan, no card)
1. Sign up at https://app.netlify.com with your GitHub account.
2. Click **Add new project** → **Import an existing project** → **GitHub** → pick `ai-twin` → **Deploy**.
3. Go to **Project configuration** → **Environment variables** and add:
   - `GEMINI_API_KEY` = your key from step 1
   - `ACCESS_CODE` = any code only you know (so nobody else uses up your free quota)
4. Go to **Deploys** → **Trigger deploy** → **Deploy project**.

### 4. Use your own domain (optional, free)
1. In Netlify, go to **Domain management** → **Add a domain** and enter `twin.aranbaev.me`.
2. In GoDaddy DNS for `aranbaev.me`, add a **CNAME** record: name `twin`, value `your-site-name.netlify.app`.

### 5. First run
1. Open the site on your phone and sign up.
2. Go to **Settings** → **AI connection** and enter your access code.
3. Tap **Create My AI** and do the live face scan in good light.
4. Go to **My AI Twin**, tap **Start talking** and talk.

On iPhone, if talking doesn't work, turn on **Settings → General → Keyboard → Enable Dictation**.

## Good to know about the free AI
- The free tier has a limit on requests per minute and per day. If you hit it, your twin says so, and you wait a minute (or until the next day).
- On Google's free tier, Google may use your conversations to improve its products. Don't tell your twin anything private.
- The site uses `gemini-flash-latest`, which always points to Google's current free Flash model. To pick a different one, set `GEMINI_MODEL` on Netlify.

## Files
- `public/index.html`, `style.css`, `app.js`: the app.
- `public/head3d.js`: the 3D head (three.js).
- `public/scan.js`: the live face scan (MediaPipe).
- three.js, MediaPipe and the face models load from jsDelivr and Google's servers, so the repo stays small.
- `public/myvoice.js` + `public/vendor/pocket-tts-fast/`: on-device voice cloning (pocket-tts-fast, MIT; Pocket TTS model weights © Kyutai, ONNX export by KevinAHM, both CC-BY-4.0).
- `netlify/edge-functions/chat.js`: the private connection to the AI. It keeps your key secret.
