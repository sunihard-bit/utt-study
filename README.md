# UTT Study Coach

A study app for Suri's Year 1 Diploma in Software Engineering courses at UTT: NTWK1007 (Networks), LOGC1002 (Reasoning & Logic / Python) and COHW1004 (Computer Hardware).

- **Main app (works offline):** https://utt.tidyassistant.com. Install it from the browser to the phone's home screen.
- **Coach (needs internet):** https://claude.ai/artifact/Vmzqstn6cmwHpYswrjS4pN. The AI tutor runs inside Claude. XP earned there comes back to the main app through the signed "Add X XP to app" link (max 1,000 XP per link, each link works once).

## How it is built

`src/` is the single source (shell + content + app code). It runs in two modes:

| Where it runs | Mode | What it does |
|---|---|---|
| utt.tidyassistant.com (no `window.claude`) | `STANDALONE` | Full app: topics, quizzes from the built-in bank, spaced repetition, speed games, XP/streak/coins/rewards, parent area, cloud backup. Coach buttons open the Claude page. |
| The Claude artifact | `COACH_MODE` | Coach chat, AI lessons, "Work it with me", photo feedback, structured questions marked by Coach. XP is held as pending and sent to the main app via a signed `#claim-…` link. |

## Updating

1. Edit files in `src/` (content is in `src/10-content.js`).
2. Run `python3 build.py` (writes `site/` and `coach/coach.html`).
3. Commit and push to `main`. The Cloudflare Worker `utt-study` serves `site/` from this public repo at utt.tidyassistant.com (GitHub's raw cache can take ~5 minutes).
4. Republish the Coach artifact from `coach/coach.html` to the same URL (capabilities: sample with images, db, user).

## Cloud backup

Progress is saved on the phone and, every ~30 seconds while studying, to Cloudflare KV namespace `utt-study-backups` under key `b:<backup code>`. The backup code is shown in the app under Progress → Settings and restores everything on a new phone.

## Live parent page

`/p/<token>` on the same domain is a read-only progress page for a parent (works on any phone, can be added to the home screen, refreshes every minute). The page is `src/parent.html` (built to `site/parent.html`); the Worker (`worker/parent.js`) serves it with the token filled in, and its data comes from `/api/parent/<token>`, which reads KV key `p:<token>` = `{"codes":[backup codes]}`. It shows a summary only: the backup code, parent PIN and raw backup never leave the Worker. Several codes can be listed (e.g. two devices): answers and quizzes are de-duplicated, and a code that was linked into another one is followed. To give a new parent link, add a `p:<20 random chars a-z2-9>` key. `build.py` writes `worker/meta.js` (topic and subject names) for it, so redeploy the Worker after content changes: modules `worker.js`, `parent.js`, `meta.js`, KV binding `BACKUP`.
