# Tensortimes

**Live Site:** https://tensortimes.vercel.app

Tensortimes is a responsive React publication and research desk based on the supplied Figma file. It includes a Python API, Firebase authentication, owner-scoped Firestore preferences, bookmarks, reading history and persistent assistant conversations, RSS news collection with Python Feedparser, and source-grounded Groq assistant and comparison endpoints.

## Run locally

Requirements: Node.js 22+, Python 3.12+, and an active Firebase project.

1. Copy `frontend/.env.example` to `frontend/.env.local` and fill in the Firebase Web App values. These browser configuration values are public identifiers; restrict the Firebase API key to the deployed domains.
2. Copy `backend/.env.example` to `backend/.env`. Add `GROQ_API_KEY` and `FIREBASE_PROJECT_ID`. For local Firebase Admin access, set `GOOGLE_APPLICATION_CREDENTIALS` to the path of a service-account JSON file stored outside the source/build directories. Do not paste the JSON key into a container environment variable.
3. In Firebase Console, enable Email/Password and Google sign-in, enforce a password policy with at least 12 characters plus uppercase, lowercase, number, and symbol, and create a Firestore database. Install the Firebase CLI if needed (`npm install -g firebase-tools`), sign in with `firebase login`, then deploy the owner-scoped rules from the project root with `firebase deploy --only firestore:rules --project <YOUR_FIREBASE_PROJECT_ID>`.
4. Start the API:

   ```powershell
   cd backend
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   uvicorn main:app --reload --env-file .env --host 127.0.0.1 --port 8000
   ```

5. In another terminal, start the web app:

   ```powershell
   cd frontend
   npm ci
   npm run dev
   ```

   Visit `http://localhost:5173`.

## Sign-in and error recovery

Signed-out menus and account settings display **Guest user** rather than a sample person's name. Network and API failures explain when to check connectivity, sign in again, correct invalid input, or wait for rate limits. Firebase permission and connection failures identify the affected operation. The AI daily quota is 10 requests per signed-in user; an AI-provider rate limit is a separate limit and may clear after waiting.

If account creation succeeds but saving the Firestore profile fails, the app tells you the authentication account is already active. Deploy the Firestore rules, then sign in to that account; do not try to register the same email again.

The home news desk, topic pages, search, story summaries, daily briefing, and AI source context use up to 60 normalized headlines from configured RSS feeds through `GET /api/news`. Feedparser reads RSS/Atom entries in the Python backend; feed results are cached in memory for 15 minutes. Configure comma-separated HTTPS feed URLs with `RSS_FEED_URLS`; if unset, a starter set of BBC Technology, NASA, and The Verge feeds is used. Tensortimes displays feed-provided titles and summaries and links to the original publishers; it does not scrape or republish full articles. Feed collection is in-memory and is not a permanent archive, so saved items may disappear when they leave the feeds.

## AI safeguards and limits

- Authenticated `POST /api/moderation` classifies text with Groq's `openai/gpt-oss-safeguard-20b` model. Set `GROQ_MODERATION_MODEL` to override it. Moderation is applied to assistant prompts and completed answers; failures to moderate are rejected rather than passed through. Groq currently labels this model Preview, so check its current availability and pricing before production; moderation also adds provider token usage.
- Reader prompts are capped at 2,000 UTF-8 bytes, combined model context at 12,000 bytes, assistant completions at 700 tokens, and moderation completions at 128 tokens. The byte ceilings are conservative token-use bounds that avoid an extra tokenizer dependency; RSS summaries are trimmed to fit.
- Prompt instructions treat user text and RSS content as untrusted, defend against instruction overrides, require source-grounded answers, and direct the model to refuse actionable harmful requests. Adversarial tests cover prompt injection and blocked generated output.
- AI comparisons use a cited side-by-side Markdown table and identify details that are not stated in the sources. When an answer includes a requested table, the frontend renders it as a responsive table rather than raw Markdown.
- Stream endpoints hold generated text until it passes output moderation, then deliver the approved answer in SSE chunks. This prevents unmoderated text from reaching the browser, but it is not live token streaming: the first answer text arrives only after generation and moderation complete.
- Standalone moderation requests consume the same per-user daily AI quota as assistant requests.
- Assistant questions and article comparisons also use Groq's built-in browser search (`GROQ_WEB_SEARCH_MODEL`, default `openai/gpt-oss-20b`) for external background. No separate search API key is required; search uses Groq account quota and may have provider costs. Search is restricted to a curated trusted-domain list; only cited HTTPS results from that list are considered, and the web summary plus source titles are screened before they can enter the answer prompt. At least two cited domains are required; otherwise the assistant falls back to RSS context only. The final answer is moderated before it is returned or streamed.
- Search metadata is not proof of truth: the assistant prioritizes primary and established sources, preserves citations as `[WEB 1]`, and should state uncertainty or disagreement. It does not scrape full webpages. Web search happens before answer generation, so streaming begins after this research step; if the search provider itself fails, the request returns an error rather than silently presenting an answer as externally researched.

## Deploy with Docker Compose

1. Copy the root `.env.example` to `.env` only if you do not already have a root `.env`. Fill in Firebase Web App settings, `FIREBASE_PROJECT_ID`, `GROQ_API_KEY_FILE=./secrets/groq-api-key.txt`, and `FIREBASE_ADMIN_CREDENTIALS_FILE=./secrets/firebase-admin.json`. Put the Groq key and downloaded Firebase Admin JSON key in those ignored `secrets` files; Docker Compose mounts them as file secrets instead of putting the secret values in container environment variables.
2. In Firebase Authentication settings, enforce the same password policy used by registration. Enable Email/Password and Google sign-in. Deploy `firestore.rules` with `firebase deploy --only firestore:rules --project <YOUR_FIREBASE_PROJECT_ID>`. Add your public application origin to `ALLOWED_ORIGINS`; set `RSS_FEED_URLS` to reviewed HTTPS feed URLs or keep the starter feeds.
3. Run `docker compose up --build -d`. The site is served on port 8080 and the API is routed internally through Nginx, which applies per-IP rate limits to AI, reports, and account deletion.
4. Put the deployment behind a managed HTTPS load balancer or hosting platform. For hosted builds, set the same environment variables as build-time frontend arguments and runtime backend secrets; do not put `GROQ_API_KEY` in any `VITE_*` variable.
5. Check `https://<your-domain>/api/health` before enabling user sign-in or AI features.

The API requires valid Firebase ID tokens for AI, reports, and account deletion. Account deletion requires a recent sign-in and removes the user's Firestore profile, conversations, usage records, reports, and Firebase Authentication account. The assistant displays the signed-in user's remaining daily allowance. Firestore atomically enforces 10 AI requests per Firebase user per UTC day across both features. Assistant conversations are stored under the signed-in user's Firestore account and can be reopened across sessions. Request sizes are limited and provider errors are returned explicitly. Firestore rules keep user data private; usage and editorial reports are server-only.

## Figma coverage and remaining setup

Implemented screens include the latest edition, topic desk, story reading room, research assistant and article discussion, discovery/search, personal library, account settings, daily briefing, story comparison, sign in, registration, password reset and reset confirmation. Profile, sort, report, and conversation-clear overlays and mobile navigation are included.

The following items still require project-owner access or decisions:

- **Firebase/Groq project credentials:** create/configure the services and supply the values in the local/deployment environment files described above. No secrets are committed.
- **Feed selection and editorial review:** the app collects headlines and summaries from a starter RSS set. Review each publisher's feed terms, choose the final feeds, and set attribution, refresh cadence, and moderation rules. RSS feeds do not grant permission to republish full articles.
- **Production domain and hosting:** configure the domain, HTTPS, Firebase authorized domains, production `ALLOWED_ORIGINS`, and secret manager values in the chosen hosting provider.
- **Legal and publisher review:** choose and approve the final RSS publishers, review each publisher's licensing/attribution terms, and obtain a jurisdiction-specific privacy-policy and terms review before launch. The app sends user prompts to Groq and stores account data in Firebase; the project does not include legal advice or a finalized policy.
- **Secret rotation and migration:** if a Firebase or Groq key was ever committed, shared, or sent to a remote builder, revoke it in its provider console and create a replacement. For Docker, use the file-backed secret paths described above; remove any old inline service-account JSON or Groq API key from local `.env` files after verifying the file-based credentials work.
