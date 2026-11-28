// Live parent page: /p/<token> (page) and /api/parent/<token> (summary JSON).
// KV key "p:<token>" holds {codes:[backup codes]}. The page never sees a backup code, PIN hash or raw state: only the summary below.
import { META } from "./meta.js";

export const TOKEN = /^[a-z2-9]{20}$/;
const TZ_MS = -4 * 3600000; // Trinidad, UTC-4 all year
const SUBJ = Object.fromEntries(META.subjects.map(([id, code, name]) => [id, { code, name }]));
const DAILY_GOAL = 50;

const day = (ms) => new Date(ms + TZ_MS).toISOString().slice(0, 10);
const levelOf = (xp) => { let L = 1; while (50 * L * (L + 1) <= xp) L++; return L; };
const realAnswer = (a) => a && a.q && !String(a.q).startsWith("game:");

async function loadStates(env, codes) {
  const seen = new Set(), out = [];
  for (let code of codes) {
    let rec = await env.BACKUP.get("b:" + code, "json");
    for (let hop = 0; hop < 3 && rec && rec.state && rec.state.movedTo && rec.state.movedTo !== code; hop++) {
      code = rec.state.movedTo; rec = await env.BACKUP.get("b:" + code, "json");
    }
    if (rec && rec.state && !seen.has(code)) { seen.add(code); out.push(rec); }
  }
  return out;
}

// Combine every device's backup. Two backups can share history (devices that synced or were linked), so nothing is added up:
// answers and quizzes are de-duplicated and every topic figure is recounted from the answers; XP per day and in total take the highest.
function combine(recs) {
  const M = { xp: 0, days: {}, lessons: {}, log: [], quizLog: [], mistakes: {}, badges: {}, name: "", best: 0, last: null, streak: 0, freezes: 0, at: null };
  const logKeys = new Set(), quizKeys = new Set();
  for (const { state: s, at } of recs) {
    M.xp = Math.max(M.xp, s.xp || 0);
    if (!M.at || at > M.at) M.at = at;
    if (s.name) M.name = s.name;
    for (const [d, x] of Object.entries(s.days || {})) M.days[d] = Math.max(M.days[d] || 0, x || 0);
    for (const [id, t] of Object.entries(s.topics || {})) M.lessons[id] = Math.max(M.lessons[id] || 0, (t && t.lessons) || 0);
    for (const a of s.log || []) { const k = a.at + "|" + a.q; if (!logKeys.has(k)) { logKeys.add(k); M.log.push(a); } }
    for (const a of s.quizLog || []) { const k = a.at + "|" + a.title; if (!quizKeys.has(k)) { quizKeys.add(k); M.quizLog.push(a); } }
    for (const m of s.mistakes || []) if (!M.mistakes[m.id] || (m.d || "") > (M.mistakes[m.id].d || "")) M.mistakes[m.id] = m;
    Object.assign(M.badges, s.badges || {});
    M.best = Math.max(M.best, s.best || 0);
    if ((s.last || "") > (M.last || "") || ((s.last || "") === (M.last || "") && (s.streak || 0) > M.streak)) { M.last = s.last; M.streak = s.streak || 0; M.freezes = s.freezes || 0; }
  }
  M.log.sort((a, b) => (a.at < b.at ? -1 : 1));
  M.quizLog.sort((a, b) => (a.at < b.at ? -1 : 1));
  // topic figures from the answers, the same way the app keeps them (last 10 answers per topic)
  M.topics = {};
  for (const a of M.log) {
    if (!realAnswer(a)) continue;
    const o = M.topics[a.t] || (M.topics[a.t] = { att: 0, ok: 0, recent: [], last: null, lessons: 0 });
    o.att++; o.ok += a.ok ? 1 : 0; o.recent.push(a.ok ? 1 : 0); if (o.recent.length > 10) o.recent.shift(); o.last = a.at;
  }
  for (const [id, n] of Object.entries(M.lessons)) if (n) (M.topics[id] || (M.topics[id] = { att: 0, ok: 0, recent: [], last: null, lessons: 0 })).lessons = n;
  // a mistake she has since answered correctly is no longer a mistake
  const lastOk = {}; for (const a of M.log) lastOk[a.q] = !!a.ok;
  for (const id of Object.keys(M.mistakes)) if (lastOk[id]) delete M.mistakes[id];
  return M;
}

const pct = (t) => (t && t.recent && t.recent.length ? Math.round(t.recent.reduce((a, b) => a + b, 0) / t.recent.length * 100) : null);
const stateOf = (t) => { const p = pct(t); if (p === null) return t && t.lessons ? "learning" : "new"; if (p >= 80 && t.att >= 5) return "mastered"; return p >= 50 ? "getting" : "learning"; };
const mins = (list) => Math.round(list.reduce((a, x) => a + Math.min(x.ms || 0, 180000), 0) / 60000); // cap 3 min per answer so an idle screen doesn't count

export function summarise(recs, now = Date.now()) {
  const M = combine(recs);
  const today = day(now), yesterday = day(now - 86400000);
  const gap = M.last ? Math.round((Date.parse(today) - Date.parse(M.last)) / 86400000) : 999;
  const ans = M.log.filter(realAnswer);
  const active = new Set(Object.keys(M.days).filter((d) => M.days[d] > 0).concat(ans.map((a) => day(Date.parse(a.at)))));
  let run = 0; for (let k = active.has(today) ? 0 : 1; active.has(day(now - k * 86400000)); k++) run++;
  const streak = Math.max(run, gap <= 1 || (gap - 1) <= M.freezes ? M.streak : 0);
  const byDay = {};
  for (const a of ans) { const d = day(Date.parse(a.at)); const o = byDay[d] || (byDay[d] = { n: 0, ok: 0, list: [] }); o.n++; o.ok += a.ok ? 1 : 0; o.list.push(a); }
  const week = [...Array(14)].map((_, k) => { const d = day(now - (13 - k) * 86400000); const o = byDay[d] || { n: 0, ok: 0, list: [] }; return { d, xp: M.days[d] || 0, n: o.n, ok: o.ok, min: mins(o.list) }; });
  const L = levelOf(M.xp);
  const topics = META.topics.map(([id, s, name]) => { const t = M.topics[id]; return { id, s, name, pct: pct(t), state: stateOf(t), att: t ? t.att : 0, last: t ? t.last : null }; });
  const subjects = META.subjects.map(([id, code, name]) => {
    const ts = topics.filter((t) => t.s === id), a = ans.filter((x) => ts.some((t) => t.id === x.t));
    return { id, code, name, pct: Math.round(ts.reduce((x, t) => x + (t.pct || 0), 0) / ts.length), mastered: ts.filter((t) => t.state === "mastered").length, total: ts.length, started: ts.filter((t) => t.state !== "new").length, n: a.length, acc: a.length ? Math.round(a.filter((x) => x.ok).length / a.length * 100) : null };
  });
  const weak = topics.filter((t) => t.pct !== null && t.state !== "mastered").sort((a, b) => a.pct - b.pct).slice(0, 3).map((t) => ({ name: t.name, code: SUBJ[t.s].code, pct: t.pct }));
  const lastAns = ans.length ? ans[ans.length - 1].at : null;
  const t = byDay[today] || { n: 0, ok: 0, list: [] };
  return {
    name: M.name || "Suri", synced: M.at, lastActive: lastAns, now: new Date(now).toISOString(),
    level: L, levelName: META.levels[Math.min(L - 1, META.levels.length - 1)], xp: M.xp, levelFrom: 50 * (L - 1) * L, levelTo: 50 * L * (L + 1),
    streak, best: Math.max(M.best, streak), goal: DAILY_GOAL,
    today: { xp: M.days[today] || 0, n: t.n, ok: t.ok, min: mins(t.list) },
    yesterdayXp: M.days[yesterday] || 0,
    totals: { n: ans.length, acc: ans.length ? Math.round(ans.filter((a) => a.ok).length / ans.length * 100) : null, min: mins(ans), quizzes: M.quizLog.length, badges: Object.keys(M.badges).length, mastered: topics.filter((t) => t.state === "mastered").length, topics: topics.length, studyDays: Object.values(M.days).filter((x) => x > 0).length },
    week, subjects, topics, weak,
    quizzes: M.quizLog.slice(-8).reverse().map((q) => ({ at: q.at, title: String(q.title || "Quiz").slice(0, 60), score: q.score, total: q.total })),
    mistakes: Object.values(M.mistakes).sort((a, b) => (b.d || "").localeCompare(a.d || "")).slice(0, 5).map((m) => { const tp = META.topics.find((x) => x[0] === m.t); return { topic: tp ? tp[2] : "", q: String(m.q || "").slice(0, 200), chosen: String(m.chosen || "").slice(0, 100), correct: String(m.correct || "").slice(0, 140), d: m.d }; }),
  };
}

export async function parentApi(env, token) {
  if (!TOKEN.test(token)) return null;
  const cfg = await env.BACKUP.get("p:" + token, "json");
  if (!cfg || !Array.isArray(cfg.codes)) return null;
  return summarise(await loadStates(env, cfg.codes));
}

export const parentManifest = (token) => JSON.stringify({
  name: "Suri's progress", short_name: "Suri's progress", start_url: "/p/" + token, scope: "/p/" + token, display: "standalone",
  background_color: "#EEF4F4", theme_color: "#0A5A5A",
  icons: [{ src: "/icon-192.png", sizes: "192x192", type: "image/png" }, { src: "/icon-512.png", sizes: "512x512", type: "image/png" }, { src: "/icon-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
});
