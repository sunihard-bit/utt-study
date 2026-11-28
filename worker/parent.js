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

export const parentPage = (token) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0A5A5A">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Suri's progress">
<title>Suri's progress</title>
<link rel="manifest" href="/p/${token}/manifest.webmanifest">
<link rel="icon" href="/icon-192.png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700&family=Figtree:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap">
<style>
:root{--bg:#EEF4F4;--paper:#FFFFFF;--ink:#11252A;--muted:#566C72;--line:#D2E0E1;--brand:#0E7C7B;--brand-2:#0A5A5A;--brand-soft:#D8EEED;--gold:#C98A0B;--gold-soft:#FBEFD2;--red:#B23A30;--red-soft:#F8E1DE;--ok:#1E8A4C;--ok-soft:#DDF1E4;
  --f-display:"Space Grotesk",system-ui,sans-serif;--f-body:"Figtree",system-ui,sans-serif;--f-mono:"JetBrains Mono",ui-monospace,monospace;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0B1517;--paper:#13211F;--ink:#E4F0EF;--muted:#90A8A6;--line:#24383A;--brand:#3CC2BC;--brand-2:#0D5452;--brand-soft:#143A39;--gold:#F0B93A;--gold-soft:#3A2E12;--red:#F07A70;--red-soft:#3D1D1A;--ok:#5BD08A;--ok-soft:#143424;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#0B1517;--paper:#13211F;--ink:#E4F0EF;--muted:#90A8A6;--line:#24383A;--brand:#3CC2BC;--brand-2:#0D5452;--brand-soft:#143A39;--gold:#F0B93A;--gold-soft:#3A2E12;--red:#F07A70;--red-soft:#3D1D1A;--ok:#5BD08A;--ok-soft:#143424;color-scheme:dark}
*{box-sizing:border-box}
html,body{background:var(--bg);color:var(--ink);margin:0}
body{font-family:var(--f-body);font-size:16px;line-height:1.5;padding-bottom:calc(24px + env(safe-area-inset-bottom,0px))}
h1,h2,h3{font-family:var(--f-display);line-height:1.15;margin:0;letter-spacing:-.01em;text-wrap:balance}
.top{background:var(--brand-2);color:#fff;padding:calc(14px + env(safe-area-inset-top,0px)) 16px 14px;position:sticky;top:0;z-index:5}
.top .in{max-width:640px;margin:0 auto;display:flex;align-items:center;gap:10px}
.top h1{font-size:19px;flex:1;min-width:0}
.live{font-family:var(--f-mono);font-size:11px;letter-spacing:.06em;opacity:.85;display:flex;align-items:center;gap:6px;white-space:nowrap}
.dot{width:8px;height:8px;border-radius:50%;background:#5BD08A;box-shadow:0 0 0 3px rgba(91,208,138,.25)}
.dot.off{background:#F0B93A;box-shadow:none}
main{max-width:640px;margin:0 auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:16px;min-width:0}
.eyebrow{font-family:var(--f-mono);font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.muted{color:var(--muted)}
.big{font-family:var(--f-display);font-weight:700;font-size:26px;line-height:1.2;margin:4px 0 2px}
.status{display:flex;gap:12px;align-items:flex-start}
.status .ic{flex:none;width:40px;height:40px;border-radius:12px;display:grid;place-items:center;font-size:20px;background:var(--ok-soft)}
.status.warn .ic{background:var(--gold-soft)}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px}
.stat{background:var(--bg);border-radius:12px;padding:10px 8px;text-align:center;min-width:0}
.stat b{display:block;font-family:var(--f-display);font-size:22px;line-height:1.1}
.stat span{font-size:12px;color:var(--muted)}
.bar{height:8px;border-radius:6px;background:var(--line);overflow:hidden}
.bar i{display:block;height:100%;border-radius:6px;background:var(--brand)}
.row{display:flex;align-items:center;gap:10px}
.between{justify-content:space-between}
.mono{font-family:var(--f-mono)}
.chart{display:grid;grid-template-columns:repeat(14,1fr);gap:2px;align-items:end;height:96px;margin-top:12px}
.chart button{all:unset;cursor:pointer;height:100%;display:flex;align-items:flex-end;justify-content:center;border-radius:4px}
.chart button:focus-visible{outline:2px solid var(--gold);outline-offset:1px}
.chart i{display:block;width:100%;max-width:18px;border-radius:4px 4px 0 0;background:var(--brand);min-height:2px}
.chart i.zero{background:var(--line)}
.chart button[aria-pressed="true"] i{outline:2px solid var(--ink);outline-offset:1px}
.axis{display:grid;grid-template-columns:repeat(14,1fr);gap:2px;font-family:var(--f-mono);font-size:10px;color:var(--muted);text-align:center;margin-top:4px}
.tip{margin-top:8px;font-size:14px;min-height:21px}
.subj{display:flex;flex-direction:column;gap:6px;padding:10px 0;border-top:1px solid var(--line)}
.subj:first-of-type{border-top:0;padding-top:4px}
details{border-top:1px solid var(--line);margin-top:10px;padding-top:8px}
summary{cursor:pointer;font-weight:600;font-size:14px;color:var(--brand);list-style:none;min-height:32px;display:flex;align-items:center}
summary::-webkit-details-marker{display:none}
.trow{display:flex;align-items:center;gap:8px;font-size:14px;padding:5px 0}
.trow .nm{flex:1;min-width:0}
.chip{font-family:var(--f-mono);font-size:11px;padding:2px 8px;border-radius:999px;background:var(--bg);color:var(--muted);white-space:nowrap}
.chip.good{background:var(--ok-soft);color:var(--ok)}
.chip.mid{background:var(--gold-soft);color:var(--gold)}
.chip.low{background:var(--red-soft);color:var(--red)}
.list{display:flex;flex-direction:column}
.list > div{padding:10px 0;border-top:1px solid var(--line)}
.list > div:first-child{border-top:0}
.mis b{display:block;font-weight:600}
.mis .a{font-size:14px;margin-top:4px}
.err{color:var(--red)}
.foot{text-align:center;font-size:12px;color:var(--muted);padding:4px 8px}
.skel{height:120px;border-radius:16px;background:linear-gradient(90deg,var(--paper),var(--line),var(--paper));background-size:200% 100%;animation:sh 1.4s infinite}
@keyframes sh{to{background-position:-200% 0}}
@media (max-width:360px){.stats{grid-template-columns:repeat(2,1fr)}}
</style>
</head>
<body>
<header class="top"><div class="in"><h1 id="ttl">Suri's progress</h1><span class="live"><span class="dot" id="dot"></span><span id="liveTxt">LIVE</span></span></div></header>
<main id="app"><div class="skel"></div><div class="skel"></div></main>
<script>
const TOKEN = ${JSON.stringify(token)};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ago = (iso) => { if (!iso) return "never"; const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 2) return "just now"; if (m < 60) return m + " min ago"; const h = Math.round(m / 60); if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
  const d = Math.round(h / 24); return d === 1 ? "yesterday" : d + " days ago"; };
const when = (iso) => new Date(iso).toLocaleString("en-TT", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Port_of_Spain" });
const dname = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-TT", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const chip = (t) => t.state === "mastered" ? '<span class="chip good">Mastered ' + t.pct + '%</span>' : t.pct === null ? '<span class="chip">' + (t.state === "learning" ? "Read lesson" : "Not started") + '</span>' : '<span class="chip ' + (t.pct >= 50 ? "mid" : "low") + '">' + t.pct + '%</span>';
let D = null, sel = 13;

function render() {
  const d = D, kn = esc(d.name), t = d.today;
  $("#ttl").textContent = d.name + "'s progress"; document.title = d.name + "'s progress";
  const studiedToday = t.n > 0 || t.xp > 0;
  const lvlPct = Math.round((d.xp - d.levelFrom) / (d.levelTo - d.levelFrom) * 100);
  $("#app").innerHTML = \`
  <section class="card"><div class="status \${studiedToday ? "" : "warn"}"><div class="ic" aria-hidden="true">\${studiedToday ? "✓" : "…"}</div><div>
    <span class="eyebrow">Today</span>
    <div class="big">\${studiedToday ? kn + " has studied today" : "No study yet today"}</div>
    <div class="muted" style="font-size:14px">\${studiedToday ? t.n + " questions, " + t.ok + " right · about " + t.min + " min · " + t.xp + " XP" + (t.xp >= d.goal ? " (daily goal met ✓)" : " of the " + d.goal + " XP daily goal") : "Last studied " + esc(ago(d.lastActive)) + (d.lastActive ? " (" + esc(when(d.lastActive)) + ")" : "")}</div>
  </div></div>
  <div class="stats">
    <div class="stat"><b>\${d.streak}</b><span>day streak</span></div>
    <div class="stat"><b>\${d.totals.acc == null ? "–" : d.totals.acc + "%"}</b><span>right overall</span></div>
    <div class="stat"><b>\${d.totals.mastered}/\${d.totals.topics}</b><span>topics mastered</span></div>
  </div></section>

  <section class="card"><div class="row between"><span class="eyebrow">Last 14 days</span><span class="muted" style="font-size:12px">questions answered</span></div>
    <div class="chart" role="group" aria-label="Questions answered each day, last 14 days">\${(() => { const mx = Math.max(10, ...d.week.map((w) => w.n)); return d.week.map((w, i) => '<button type="button" data-i="' + i + '" aria-pressed="' + (i === sel) + '" aria-label="' + esc(dname(w.d)) + ': ' + w.n + ' questions"><i class="' + (w.n ? "" : "zero") + '" style="height:' + (w.n ? Math.max(6, Math.round(w.n / mx * 96)) : 2) + 'px"></i></button>').join(""); })()}</div>
    <div class="axis">\${d.week.map((w, i) => "<span>" + (i % 2 === 1 ? new Date(w.d + "T12:00:00Z").getUTCDate() : "") + "</span>").join("")}</div>
    <div class="tip" id="tip"></div>
    <p class="muted" style="margin:6px 0 0;font-size:13px">Studied on \${d.week.filter((w) => w.n || w.xp).length} of the last 14 days · \${d.totals.studyDays} study days in total</p>
  </section>

  <section class="card"><span class="eyebrow">Subjects</span>
    \${d.subjects.map((s) => { const ts = d.topics.filter((t) => t.s === s.id); return \`<div class="subj">
      <div class="row between"><b>\${esc(s.name)} <span class="mono muted" style="font-size:12px;font-weight:400">\${esc(s.code)}</span></b><b class="mono">\${s.pct}%</b></div>
      <div class="bar" role="img" aria-label="\${esc(s.name)} \${s.pct}% ready"><i style="width:\${s.pct}%"></i></div>
      <span class="muted" style="font-size:13px">\${s.started} of \${s.total} topics started · \${s.mastered} mastered · \${s.n} questions answered\${s.acc == null ? "" : ", " + s.acc + "% right"}</span>
      <details><summary>See all \${s.total} topics</summary>\${ts.map((t) => '<div class="trow"><span class="nm">' + esc(t.name) + '</span>' + chip(t) + '</div>').join("")}</details>
    </div>\`; }).join("")}
    <p class="muted" style="margin:8px 0 0;font-size:12px">The % for a topic is how many of her last 10 answers on it were right. "Mastered" means 80%+ after at least 5 questions.</p>
  </section>

  \${d.weak.length ? \`<section class="card"><span class="eyebrow">Needs more practice</span><div class="list" style="margin-top:4px">\${d.weak.map((w) => '<div class="row between"><span>' + esc(w.name) + ' <span class="mono muted" style="font-size:12px">' + esc(w.code) + '</span></span><span class="chip ' + (w.pct >= 50 ? "mid" : "low") + '">' + w.pct + '%</span></div>').join("")}</div></section>\` : ""}

  <section class="card"><span class="eyebrow">Recent quizzes</span>
    \${d.quizzes.length ? '<div class="list" style="margin-top:4px">' + d.quizzes.map((q) => { const p = q.total ? Math.round(q.score / q.total * 100) : 0; return '<div class="row between"><span style="min-width:0"><b style="font-weight:600">' + esc(q.title) + '</b><br><span class="muted" style="font-size:13px">' + esc(when(q.at)) + '</span></span><span class="chip ' + (p >= 80 ? "good" : p >= 50 ? "mid" : "low") + '">' + q.score + "/" + q.total + '</span></div>'; }).join("") + "</div>" : '<p class="muted" style="margin:6px 0 0">No quizzes yet.</p>'}
  </section>

  \${d.mistakes.length ? \`<section class="card"><span class="eyebrow">Recent mistakes</span><p class="muted" style="margin:4px 0 0;font-size:13px">Good ones to ask her about. The app brings these back for review.</p>
    <div class="list" style="margin-top:4px">\${d.mistakes.map((m) => '<div class="mis"><span class="muted" style="font-size:12px">' + esc(m.topic) + '</span><b>' + esc(m.q) + '</b><div class="a"><span class="err">She chose:</span> ' + esc(m.chosen) + '<br><span style="color:var(--ok)">Answer:</span> ' + esc(m.correct) + '</div></div>').join("")}</div></section>\` : ""}

  <section class="card"><span class="eyebrow">All time</span>
    <div class="stats">
      <div class="stat"><b>\${d.level}</b><span>level</span></div>
      <div class="stat"><b>\${d.xp}</b><span>XP</span></div>
      <div class="stat"><b>\${d.best}</b><span>best streak</span></div>
      <div class="stat"><b>\${d.totals.n}</b><span>questions</span></div>
      <div class="stat"><b>\${d.totals.quizzes}</b><span>quizzes</span></div>
      <div class="stat"><b>\${d.totals.min < 120 ? d.totals.min + "m" : Math.round(d.totals.min / 6) / 10 + "h"}</b><span>practice time</span></div>
    </div>
    <p style="margin:12px 0 4px;font-size:14px"><b>\${esc(d.levelName)}</b> <span class="muted">· \${d.levelTo - d.xp} XP to level \${d.level + 1}</span></p>
    <div class="bar"><i style="width:\${lvlPct}%;background:var(--gold)"></i></div>
  </section>
  <p class="foot">Updates by itself while open. Her phone saves about every 30 seconds while she studies.<br>Last saved \${esc(ago(d.synced))}.</p>\`;
  $(".chart").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; sel = +b.dataset.i; render(); };
  const w = d.week[sel]; $("#tip").innerHTML = "<b>" + esc(dname(w.d)) + ":</b> " + (w.n ? w.n + " questions, " + w.ok + " right · about " + w.min + " min · " + w.xp + " XP" : w.xp ? w.xp + " XP (lessons)" : "no study");
}

async function load() {
  try {
    const r = await fetch("/api/parent/" + TOKEN, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    D = await r.json(); render();
    $("#dot").className = "dot"; $("#liveTxt").textContent = "LIVE";
  } catch (e) {
    $("#dot").className = "dot off"; $("#liveTxt").textContent = "OFFLINE";
    if (!D) $("#app").innerHTML = '<section class="card"><h2>Can\\'t load right now</h2><p class="muted">Check the phone has internet, then pull down to refresh.</p></section>';
  }
}
load();
setInterval(() => { if (!document.hidden) load(); }, 60000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
</script>
</body>
</html>`;
