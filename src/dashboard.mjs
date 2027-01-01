// Dashboard frontend — served by the Worker at GET /dashboard, no build step.
// Inline CSS/JS, system fonts, light/dark. Public page is DEMO data only:
// real client data stays behind bearer-authenticated MCP tools, and real
// approvals still require the separate human-held approval token
// (POST /approvals). Queue buttons here only change local demo state —
// nothing is sent anywhere and nothing posts to Google.
import { APP_NAME, APP_TAGLINE, VERSION } from "./config.mjs";
import { demoReviews, demoLocation, demoMedia, demoPosts, demoPerformance,
  demoKeywords, demoClients, DEMO_CLIENT } from "./mock.mjs";
import { compactReview } from "./gbp.mjs";
import { weeklyReport } from "./report.mjs";
import { profileAudit } from "./audit-profile.mjs";
import { bulkDrafts } from "./templates.mjs";
import { onboardingStatus } from "./onboarding.mjs";

export const esc = s => String(s ?? "").replace(/[&<>\"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback;
const fmt = v => num(v).toLocaleString("en-IN");

function relTime(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const days = Math.floor((now - t) / 864e5);
  if (days <= 0) return "today";
  if (days === 1) return "1 day ago";
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  return months === 1 ? "1 month ago" : `${months} months ago`;
}
const starsHtml = n => {
  const s = Math.max(0, Math.min(5, Math.round(num(n))));
  return `<span class="stars" role="img" aria-label="${esc(s)} out of 5 stars">` +
    `<span aria-hidden="true">${"★".repeat(s)}${"☆".repeat(5 - s)}</span></span>`;
};
const deltaHtml = (cur, prev) => {
  if (!Number.isFinite(Number(prev)) || !Number(prev)) return "";
  const pct = Math.round(((num(cur) - num(prev)) / num(prev)) * 100);
  const cls = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  const sign = pct > 0 ? "+" : "";
  return ` <span class="delta ${cls}">${sign}${pct}% vs prev. week</span>`;
};
const pill = (text, kind = "secondary") => `<span class="badge badge-${kind}">${esc(text)}</span>`;

export const DASHBOARD_CSS = `
:root{color-scheme:light;--bg:#fafafa;--surface:#fff;--surface2:#f4f4f5;--text:#09090b;
--muted:#52525b;--border:#e4e4e7;--primary:#18181b;--on-primary:#fafafa;--ring:#71717a;
--amber:#b45309;--amber-bg:#fef3c7;--green:#15803d;--green-bg:#dcfce7;--red:#b91c1c;
--red-bg:#fee2e2;--blue:#1d4ed8;--blue-bg:#dbeafe;--radius:.625rem;
--shadow:0 1px 2px rgb(0 0 0/.05)}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;
--bg:#09090b;--surface:#101012;--surface2:#1c1c1f;--text:#fafafa;--muted:#a1a1aa;
--border:#27272a;--primary:#fafafa;--on-primary:#18181b;--ring:#a1a1aa;--amber:#fbbf24;
--amber-bg:#451a03;--green:#4ade80;--green-bg:#052e16;--red:#f87171;--red-bg:#450a0a;
--blue:#93c5fd;--blue-bg:#172554;--shadow:none}}
:root[data-theme="dark"]{color-scheme:dark;--bg:#09090b;--surface:#101012;--surface2:#1c1c1f;
--text:#fafafa;--muted:#a1a1aa;--border:#27272a;--primary:#fafafa;--on-primary:#18181b;
--ring:#a1a1aa;--amber:#fbbf24;--amber-bg:#451a03;--green:#4ade80;--green-bg:#052e16;
--red:#f87171;--red-bg:#450a0a;--blue:#93c5fd;--blue-bg:#172554;--shadow:none}
*{box-sizing:border-box}html{scroll-behavior:smooth}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*{transition:none!important;animation:none!important}}
body{margin:0;background:var(--bg);color:var(--text);line-height:1.5;font-size:15px;
font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
-webkit-font-smoothing:antialiased}
a{color:inherit}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
:focus-visible{outline:2px solid var(--ring);outline-offset:2px;border-radius:4px}
.skip{position:absolute;left:1rem;top:-4rem;background:var(--primary);color:var(--on-primary);
padding:.5rem 1rem;border-radius:0 0 var(--radius) var(--radius);z-index:20}
.skip:focus{top:0}
.layout{display:grid;grid-template-columns:15rem minmax(0,1fr);min-height:100vh}
.layout>*,.grid>*{min-width:0}img,svg{max-width:100%}
.sidebar{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:1.25rem;
padding:1.25rem 1rem;border-right:1px solid var(--border);background:var(--surface)}
.brand{display:flex;align-items:center;gap:.625rem;font-weight:650;letter-spacing:-.01em}
.logo{width:2rem;height:2rem;border-radius:.5rem;background:var(--primary);color:var(--on-primary);
display:grid;place-items:center;font-weight:700;font-size:.85rem;flex:none}
.brand small{display:block;font-weight:400;color:var(--muted);font-size:.75rem}
.nav{display:flex;flex-direction:column;gap:.125rem}
.nav a{display:flex;align-items:center;gap:.5rem;padding:.45rem .625rem;border-radius:.5rem;
text-decoration:none;font-size:.9rem;color:var(--muted)}
.nav a:hover{background:var(--surface2);color:var(--text)}
.nav .count{margin-left:auto}
.side-foot{margin-top:auto;font-size:.78rem;color:var(--muted);display:grid;gap:.35rem}
.side-foot a{color:var(--muted)}
main{padding:1.5rem clamp(1rem,3vw,2.5rem) 3rem;max-width:72rem;width:100%;margin:0 auto}
.topbar{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem;margin-bottom:1rem}
.topbar h1{font-size:1.45rem;letter-spacing:-.02em;margin:0}
.topbar .sub{color:var(--muted);font-size:.9rem;width:100%;margin:0}
.spacer{flex:1}
.banner{display:flex;gap:.625rem;align-items:flex-start;border:1px solid var(--border);
background:var(--surface);border-radius:var(--radius);padding:.75rem 1rem;font-size:.9rem;margin-bottom:1.5rem}
.banner strong{white-space:nowrap}
section{scroll-margin-top:1.25rem;margin-bottom:2.25rem}
.section-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:.625rem;margin-bottom:.875rem}
.section-head h2{font-size:1.05rem;letter-spacing:-.01em;margin:0}
.section-head p{margin:0;color:var(--muted);font-size:.875rem}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);
box-shadow:var(--shadow);padding:1.125rem}
.grid{display:grid;gap:1rem}.kpis{grid-template-columns:repeat(auto-fit,minmax(min(11rem,100%),1fr))}
.kpi .label{font-size:.82rem;color:var(--muted);font-weight:550}
.kpi .value{font-size:1.9rem;font-weight:700;letter-spacing:-.03em;line-height:1.15;font-variant-numeric:tabular-nums}
.kpi .hint{font-size:.82rem;color:var(--muted)}
.stars{color:var(--amber);letter-spacing:.08em;font-size:.9em}
.delta{font-size:.78rem;font-weight:600}.delta.up{color:var(--green)}.delta.down{color:var(--red)}.delta.flat{color:var(--muted)}
.badge{display:inline-flex;align-items:center;gap:.3rem;border:1px solid var(--border);border-radius:999px;
padding:.08rem .55rem;font-size:.74rem;font-weight:600;line-height:1.5;background:var(--surface2);color:var(--text);white-space:nowrap}
.badge-amber{background:var(--amber-bg);color:var(--amber);border-color:transparent}
.badge-green{background:var(--green-bg);color:var(--green);border-color:transparent}
.badge-red{background:var(--red-bg);color:var(--red);border-color:transparent}
.badge-blue{background:var(--blue-bg);color:var(--blue);border-color:transparent}
.badge-outline{background:transparent;color:var(--muted)}
.btn{display:inline-flex;align-items:center;gap:.4rem;border:1px solid transparent;border-radius:.5rem;
padding:.45rem .85rem;font:inherit;font-size:.875rem;font-weight:550;cursor:pointer;text-decoration:none;
background:var(--primary);color:var(--on-primary);transition:opacity .15s}
.btn:hover{opacity:.88}.btn-outline{background:var(--surface);color:var(--text);border-color:var(--border)}
.btn-ghost{background:transparent;color:var(--muted)}.btn-ghost:hover{background:var(--surface2);color:var(--text);opacity:1}
.btn-sm{padding:.3rem .65rem;font-size:.82rem}.btn[disabled]{opacity:.45;cursor:not-allowed}
.toolbar{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin-bottom:1rem}
.toolbar .btn[aria-pressed="true"]{background:var(--primary);color:var(--on-primary);border-color:transparent}
.input{font:inherit;font-size:16px;padding:.45rem .75rem;border:1px solid var(--border);border-radius:.5rem;
background:var(--surface);color:var(--text);min-width:min(16rem,100%)}
.input::placeholder{color:var(--muted)}
.review{display:grid;gap:.625rem}.review+.review{margin-top:1rem}
.review-head{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem}
.avatar{width:2rem;height:2rem;border-radius:50%;background:var(--surface2);border:1px solid var(--border);
display:grid;place-items:center;font-size:.8rem;font-weight:650;flex:none}
.review-head .who{font-weight:600}.review-head time{color:var(--muted);font-size:.82rem}
.comment{margin:0}.reply{border-left:3px solid var(--border);padding:.25rem 0 .25rem .75rem;color:var(--muted);font-size:.92rem}
.draft{border:1px dashed var(--border);border-radius:.5rem;padding:.75rem;background:var(--bg)}
.draft label{font-size:.8rem;font-weight:600;color:var(--muted);display:block;margin-bottom:.4rem}
textarea{width:100%;font:inherit;font-size:16px;border:1px solid var(--border);border-radius:.5rem;
background:var(--surface);color:var(--text);padding:.55rem .7rem;resize:vertical;min-height:3.4rem}
.row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}.muted{color:var(--muted)}.small{font-size:.85rem}
.queue-item{display:grid;gap:.5rem}.queue-item+.queue-item{margin-top:1rem}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.82em;
background:var(--surface2);border-radius:.3rem;padding:.1rem .35rem;overflow-wrap:anywhere}
.bar{height:.5rem;border-radius:999px;background:var(--surface2);overflow:hidden;min-width:3rem;flex:1}
.bar>i{display:block;height:100%;background:var(--primary);border-radius:999px}
.dist{display:grid;gap:.4rem}.dist-row{display:flex;align-items:center;gap:.625rem;font-size:.85rem;font-variant-numeric:tabular-nums}
table{border-collapse:collapse;width:100%;font-size:.9rem}
th,td{text-align:left;padding:.6rem .75rem;border-bottom:1px solid var(--border);vertical-align:top}
th{font-size:.78rem;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);font-weight:600}
tbody tr:last-child td{border-bottom:0}
.table-wrap{overflow-x:auto;padding:0}.table-wrap table{min-width:36rem}
pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.86rem}
.steps{list-style:none;margin:0;padding:0;display:grid;gap:.75rem}
.steps li{display:flex;gap:.75rem;align-items:flex-start}
.step-icon{width:1.45rem;height:1.45rem;border-radius:50%;flex:none;display:grid;place-items:center;
border:1px solid var(--border);font-size:.8rem;background:var(--surface2);color:var(--muted)}
.step-icon.done{background:var(--green-bg);color:var(--green);border-color:transparent;font-weight:700}
.checks{list-style:none;margin:0;padding:0;display:grid;gap:.45rem;font-size:.9rem}
.empty{color:var(--muted);text-align:center;padding:1.5rem 1rem}
footer{color:var(--muted);font-size:.82rem;border-top:1px solid var(--border);padding-top:1rem}
.skeleton{border-radius:var(--radius);background:var(--surface2);min-height:5.5rem;animation:pulse 1.4s ease-in-out infinite}
@keyframes pulse{50%{opacity:.45}}
.error-banner{border:1px solid transparent;background:var(--red-bg);color:var(--red);border-radius:var(--radius);padding:.75rem 1rem;display:flex;gap:.75rem;align-items:center;flex-wrap:wrap}
select.input{min-width:12rem;max-width:100%}
@media (pointer:coarse){.btn,.btn-sm,.nav a{min-height:2.75rem}.btn-sm{padding:.55rem .8rem}.nav a{padding:.6rem .7rem}}

/* Wave E components: command palette, toasts, sortable headers, sparkline */
kbd{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.72em;border:1px solid var(--border);
border-bottom-width:2px;border-radius:.3rem;padding:.05rem .35rem;background:var(--surface2);color:var(--muted)}
.palette-backdrop{position:fixed;inset:0;background:rgb(0 0 0/.45);z-index:40;display:grid;
justify-items:center;align-items:start;padding:12vh 1rem 1rem}
.palette-backdrop[hidden]{display:none}
.palette{width:min(34rem,100%);background:var(--surface);border:1px solid var(--border);
border-radius:.75rem;box-shadow:0 16px 48px rgb(0 0 0/.25);overflow:hidden}
.palette input{width:100%;font:inherit;font-size:1rem;padding:.85rem 1rem;border:0;border-bottom:1px solid var(--border);
background:var(--surface);color:var(--text)}
.palette:focus-within{outline:2px solid var(--ring);outline-offset:2px}.palette input:focus{outline:none}
.palette ul{list-style:none;margin:0;padding:.375rem;max-height:20rem;overflow:auto}
.palette li{display:flex;gap:.5rem;align-items:center;padding:.5rem .625rem;border-radius:.5rem;cursor:pointer;font-size:.92rem}
.palette li[aria-selected="true"]{background:var(--surface2)}
.palette .hint{margin-left:auto;color:var(--muted);font-size:.78rem}
.palette .palette-empty{padding:1rem;color:var(--muted);font-size:.9rem;text-align:center}
.toasts{position:fixed;right:1rem;bottom:1rem;z-index:50;display:grid;gap:.5rem;max-width:min(22rem,calc(100vw - 2rem))}
.toast{background:var(--primary);color:var(--on-primary);border-radius:.625rem;padding:.65rem .9rem;
font-size:.88rem;box-shadow:0 8px 24px rgb(0 0 0/.22);display:flex;gap:.5rem;align-items:center}
.toast-error{background:#b91c1c;color:#fff}
:root[data-density="compact"] .card{padding:.75rem}:root[data-density="compact"] section{margin-bottom:1.25rem}
:root[data-accent="blue"]{--primary:#1d4ed8;--on-primary:#fff}:root[data-accent="green"]{--primary:#15803d;--on-primary:#fff}
:root[data-accent="amber"]{--primary:#b45309;--on-primary:#fff}
.field{display:grid;gap:.35rem;margin:.5rem 0}.field>span{font-weight:600;color:var(--muted)}
@media print{.sidebar,.topbar .btn,.toolbar,.palette-backdrop,.toasts{display:none!important}main{max-width:none}}
th button.sort{font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0;
text-transform:inherit;letter-spacing:inherit;font-weight:inherit;display:inline-flex;gap:.25rem;align-items:center}
th button.sort:hover{color:var(--text)}
.spark{display:block;width:100%;height:3.5rem}
.spark polyline{fill:none;stroke:var(--primary);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.spark circle{fill:var(--surface);stroke:var(--primary);stroke-width:2}
.trend-meta{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;color:var(--muted);font-size:.82rem;margin-top:.375rem}
details.payload{margin-top:.5rem}details.payload summary{cursor:pointer;font-size:.85rem;font-weight:600;color:var(--muted)}
details.payload pre{margin-top:.5rem;background:var(--surface2);border-radius:.5rem;padding:.75rem;max-height:16rem;overflow:auto}

@media (max-width:56rem){.layout{grid-template-columns:1fr}
.sidebar{position:static;height:auto;border-right:0;border-bottom:1px solid var(--border);padding:.875rem 1rem}
.nav{flex-direction:row;overflow-x:auto;padding-bottom:.25rem}.nav a{white-space:nowrap}
.nav .count{margin-left:.25rem}.side-foot{display:none}main{padding-top:1.125rem}}
`;

// Client JS: theme toggle, review filters/search, local-only demo queue
// state, copy buttons. No network calls, no tokens, no storage of client data
// (only the theme preference, guarded for sandboxed previews).
const CLIENT_JS = `
(function(){
"use strict";
var root=document.documentElement;
function store(v){try{if(v)localStorage.setItem("opengbiz-theme",v);else return localStorage.getItem("opengbiz-theme");}catch(e){return null;}}
var saved=store();
if(saved==="dark"||saved==="light")root.setAttribute("data-theme",saved);
var toggle=document.getElementById("theme-toggle");
function isDark(){var t=root.getAttribute("data-theme");
 if(t)return t==="dark";
 return window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches;}
function syncToggle(){if(toggle){toggle.setAttribute("aria-pressed",String(isDark()));
 toggle.textContent=isDark()?"Light mode":"Dark mode";}}
if(toggle)toggle.addEventListener("click",function(){
 var next=isDark()?"light":"dark";root.setAttribute("data-theme",next);store(next);syncToggle();});
syncToggle();

var live=document.getElementById("live");
function announce(msg){if(live)live.textContent=msg;}

var filterBtns=[].slice.call(document.querySelectorAll("[data-filter]"));
var cards=[].slice.call(document.querySelectorAll("[data-review]"));
var search=document.getElementById("review-search");
var shown=document.getElementById("reviews-shown");
var active="all";
function applyFilter(){
 var q=search?search.value.trim().toLowerCase():"";var n=0;
 cards.forEach(function(card){
  var okFilter=active==="all"||card.getAttribute("data-state")===active||
   (active==="low"&&Number(card.getAttribute("data-stars"))<=3&&card.getAttribute("data-state")==="unreplied");
  var okSearch=!q||(card.getAttribute("data-search")||"").indexOf(q)>-1;
  var show=okFilter&&okSearch;card.hidden=!show;if(show)n++;});
 if(shown)shown.textContent=n+" of "+cards.length+" reviews shown";
 var empty=document.getElementById("reviews-empty");if(empty)empty.hidden=n!==0;
}
filterBtns.forEach(function(btn){btn.addEventListener("click",function(){
 active=btn.getAttribute("data-filter");
 filterBtns.forEach(function(b){b.setAttribute("aria-pressed",String(b===btn));});
 applyFilter();});});
if(search)search.addEventListener("input",applyFilter);
applyFilter();

var pending=cards.length?document.querySelectorAll("[data-queue-item]").length:0;
function setPending(n){pending=n;
 [].slice.call(document.querySelectorAll("[data-pending-count]")).forEach(function(el){el.textContent=String(n);});}
setPending(document.querySelectorAll("[data-queue-item]").length);
[].slice.call(document.querySelectorAll("[data-queue-action]")).forEach(function(btn){
 btn.addEventListener("click",function(){
  var id=btn.getAttribute("data-queue-action");
  var item=document.querySelector('[data-queue-item="'+id+'"]');
  if(!item||item.getAttribute("data-decided"))return;
  var approve=btn.getAttribute("data-decision")==="approve";
  item.setAttribute("data-decided",approve?"approved":"rejected");
  var status=item.querySelector("[data-queue-status]");
  if(status){status.textContent=approve?"Approved in demo":"Rejected in demo";
   status.className="badge "+(approve?"badge-green":"badge-red");}
  [].slice.call(item.querySelectorAll("[data-queue-action]")).forEach(function(b){b.disabled=true;});
  setPending(Math.max(0,pending-1));
  announce((approve?"Approved":"Rejected")+" in demo only. Nothing was posted. "+pending+" still pending.");
 });});

[].slice.call(document.querySelectorAll("[data-copy]")).forEach(function(btn){
 btn.addEventListener("click",function(){
  var el=document.getElementById(btn.getAttribute("data-copy"));if(!el)return;
  var text=typeof el.value==="string"?el.value:el.textContent;
  function done(){var old=btn.textContent;btn.textContent="Copied";announce("Copied to clipboard.");
   setTimeout(function(){btn.textContent=old;},1600);}
  if(navigator.clipboard&&navigator.clipboard.writeText){
   navigator.clipboard.writeText(text).then(done,function(){announce("Copy failed; select the text manually.");});
  }else if(el.select){el.focus();el.select();announce("Text selected; press copy.");}
 });});
})();
`;

function overviewSection({ report, audit, reviews }) {
  const s = report.summary || {};
  const perf = report.performance?.metrics, prev = report.performance?.previous_week;
  const dist = [5, 4, 3, 2, 1].map(star => ({
    star, count: reviews.filter(r => num(r.stars) === star).length }));
  const maxDist = Math.max(1, ...dist.map(d => d.count));
  const missing = Array.isArray(audit.missing) ? audit.missing : [];
  const score = num(audit.score);
  return `<section id="overview" aria-labelledby="overview-h">
  <div class="section-head"><h2 id="overview-h">Overview</h2>
  <p>${esc(report.label || "Business")} · last ${esc(report.period_days ?? 7)} days</p></div>
  <div class="grid kpis">
    <div class="card kpi"><div class="label">Average rating</div>
      <div class="value">${esc(s.averageRating ?? "—")}</div>
      <div class="hint">${starsHtml(s.averageRating)} · ${fmt(s.total)} reviews</div></div>
    <div class="card kpi"><div class="label">Unreplied reviews</div>
      <div class="value">${fmt(s.unreplied)}</div>
      <div class="hint">${fmt(s.lowStarUnreplied)} low-star (1–3★) need a reply first</div></div>
    <div class="card kpi"><div class="label">Profile completeness</div>
      <div class="value">${esc(score)}<span class="muted" style="font-size:1rem">/100</span></div>
      <div class="hint">${esc(audit.grade || "")} · ${missing.length} gap${missing.length === 1 ? "" : "s"} to fix</div></div>
    <div class="card kpi"><div class="label">New reviews</div>
      <div class="value">${fmt(report.new_reviews?.count)}</div>
      <div class="hint">avg ${esc(report.new_reviews?.averageRating ?? "—")}★ this period</div></div>
    ${perf ? `<div class="card kpi"><div class="label">Impressions</div>
      <div class="value">${fmt(perf.impressions)}</div>
      <div class="hint">${deltaHtml(perf.impressions, prev?.impressions) || "this period"}</div></div>` : ""}
  </div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(16rem,100%),1fr));margin-top:1rem">
    <div class="card"><h3 style="margin-top:0;font-size:.95rem">Rating distribution</h3>
      ${reviews.length ? `<div class="dist">${dist.map(d => `
        <div class="dist-row"><span aria-hidden="true">${d.star}★</span><span class="sr-only">${d.star} stars:</span>
        <span class="bar" aria-hidden="true"><i style="width:${Math.round((d.count / maxDist) * 100)}%"></i></span>
        <span>${d.count}</span></div>`).join("")}</div>`
      : `<p class="muted small">No reviews yet.</p>`}</div>
    <div class="card"><h3 style="margin-top:0;font-size:.95rem">Audit score — profile completeness gaps</h3>
      <div class="row" style="margin-bottom:.75rem"><span class="bar" role="progressbar"
        aria-label="Profile completeness score" aria-valuemin="0" aria-valuemax="100"
        aria-valuenow="${esc(Math.max(0, Math.min(100, score)))}"><i style="width:${Math.max(0, Math.min(100, score))}%"></i></span>
        <strong>${esc(score)}/100</strong></div>
      ${missing.length ? `<ul class="checks">${missing.map(m =>
        `<li><code>${esc(m.id)}</code> — ${esc(m.fix)}</li>`).join("")}</ul>`
      : `<p class="muted small">No gaps found. Profile looks complete.</p>`}</div>
  </div></section>`;
}

function reviewsSection({ reviews, drafts }) {
  const byId = new Map((drafts.drafts || []).map(d => [d.review_id, d]));
  const unreplied = reviews.filter(r => !r.replied).length;
  const card = r => {
    const d = byId.get(r.review_id);
    const state = r.replied ? "replied" : "unreplied";
    const searchText = `${r.reviewer || ""} ${r.comment || ""}`.toLowerCase();
    return `<article class="card review" data-review data-state="${state}"
      data-stars="${esc(num(r.stars))}" data-search="${esc(searchText)}">
      <div class="review-head"><span class="avatar" aria-hidden="true">${esc((r.reviewer || "?").trim().charAt(0).toUpperCase() || "?")}</span>
        <span class="who">${esc(r.reviewer || "Customer")}</span>${starsHtml(r.stars)}
        ${r.replied ? pill("Replied", "green") : num(r.stars) <= 3 ? pill("Needs reply · low-star", "red") : pill("Needs reply", "amber")}
        <span class="spacer"></span><time datetime="${esc(r.created_at || "")}">${esc(relTime(r.created_at))}</time></div>
      <p class="comment">${esc(r.comment || "(no comment)")}</p>
      ${r.reply ? `<div class="reply"><strong>Your reply:</strong> ${esc(r.reply)}</div>` : ""}
      ${d && !r.replied ? `<div class="draft">
        <label for="draft-${esc(r.review_id)}">Draft reply (${esc(d.language)}) — edit before approval</label>
        <textarea id="draft-${esc(r.review_id)}" rows="2">${esc(d.draft)}</textarea>
        <div class="row" style="margin-top:.5rem">
          <button type="button" class="btn btn-outline btn-sm" data-copy="draft-${esc(r.review_id)}">Copy draft</button>
          <a class="btn btn-ghost btn-sm" href="#approvals">Review in approval queue</a>
          ${d.low_star ? pill("1–3★ · always human-approved", "amber") : ""}
        </div></div>` : ""}
    </article>`;
  };
  return `<section id="reviews" aria-labelledby="reviews-h">
  <div class="section-head"><h2 id="reviews-h">Reviews inbox</h2>
  <p>${unreplied} unreplied · drafts are suggestions, a human approves exact text before anything posts</p></div>
  <div class="toolbar" role="group" aria-label="Filter reviews">
    ${[["all", "All"], ["unreplied", "Unreplied"], ["low", "Low-star first"], ["replied", "Replied"]]
      .map(([v, label], i) => `<button type="button" class="btn btn-outline btn-sm" data-filter="${v}"
        aria-pressed="${i === 0}">${label}</button>`).join("")}
    <label class="sr-only" for="review-search">Search reviews</label>
    <input class="input" id="review-search" type="search" placeholder="Search reviewer or text…" autocomplete="off">
    <span class="muted small" id="reviews-shown" role="status"></span>
  </div>
  ${reviews.length ? reviews.map(card).join("") : `<div class="card empty">No reviews yet.</div>`}
  <div class="card empty" id="reviews-empty" hidden>No reviews match this filter.</div>
  </section>`;
}

function approvalsSection({ approvals }) {
  return `<section id="approvals" aria-labelledby="approvals-h">
  <div class="section-head"><h2 id="approvals-h">Approval queue</h2>
  <p><span data-pending-count>${approvals.length}</span> pending</p></div>
  <div class="banner"><strong>How approval works</strong><span>Every Google write needs a
  single-use, exact-payload approval (15-minute expiry) created with the separate human-held
  approval token via <code>POST /approvals</code>. The agent token cannot approve its own work.
  Buttons below only change this demo page — they send nothing.</span></div>
  ${approvals.length ? approvals.map((a, i) => {
    const id = `q${i}`;
    return `<article class="card queue-item" data-queue-item="${id}">
    <div class="review-head"><code>${esc(a.tool || "gbp_reply_review")}</code>
      ${a.stars ? starsHtml(a.stars) : ""}<span class="who">${esc(a.reviewer || a.client_label || "")}</span>
      <span class="spacer"></span><span class="badge badge-amber" data-queue-status>Pending approval</span></div>
    <p class="comment">${esc(a.summary || a.draft || "")}</p>
    <p class="muted small" style="margin:0">Exact payload is hashed at approval time; editing the
    text afterwards invalidates the approval. Expires 15 minutes after creation.</p>
    <div class="row">
      <button type="button" class="btn btn-sm" data-queue-action="${id}" data-decision="approve">Approve (demo)</button>
      <button type="button" class="btn btn-outline btn-sm" data-queue-action="${id}" data-decision="reject">Reject (demo)</button>
    </div></article>`; }).join("")
  : `<div class="card empty">Queue is clear — nothing waiting for approval.</div>`}
  </section>`;
}

function clientsSection({ clients }) {
  const statusPill = c => {
    const s = String(c.status || "connected").toLowerCase();
    if (s.includes("expir") || s.includes("reconnect")) return pill(c.status, "amber");
    if (s.includes("onboard") || s.includes("pending")) return pill(c.status, "blue");
    if (s.includes("revoked") || s.includes("error")) return pill(c.status, "red");
    return pill(c.status || "Connected", "green");
  };
  return `<section id="clients" aria-labelledby="clients-h">
  <div class="section-head"><h2 id="clients-h">Clients</h2>
  <p>Every connected business, one place — no per-location fee in core</p></div>
  ${clients.length ? `<div class="card table-wrap" tabindex="0" role="region" aria-label="Clients table">
    <table><caption class="sr-only">Connected clients and their status</caption>
    <thead><tr><th scope="col">Business</th><th scope="col">Status</th><th scope="col">Rating</th>
    <th scope="col">Unreplied</th><th scope="col">Onboarding</th></tr></thead>
    <tbody>${clients.map(c => `<tr>
      <td><strong>${esc(c.label || c.id)}</strong><br><code>${esc(c.id || "")}</code></td>
      <td>${statusPill(c)}${c.detail ? `<br><span class="muted small">${esc(c.detail)}</span>` : ""}</td>
      <td>${c.rating != null ? `${esc(c.rating)} ★` : "—"}</td>
      <td>${c.unreplied != null ? fmt(c.unreplied) : "—"}</td>
      <td>${esc(c.progress || "—")}</td></tr>`).join("")}</tbody></table></div>`
  : `<div class="card empty">No clients connected yet. Mint a signed connect link and send it to the business.</div>`}
  </section>`;
}

function reportSection({ report }) {
  const perf = report.performance?.metrics, prev = report.performance?.previous_week;
  const keywords = Array.isArray(report.keywords) ? report.keywords : [];
  const maxKw = Math.max(1, ...keywords.map(k => num(k.impressions)));
  const metric = (label, key) => perf ? `<div class="card kpi"><div class="label">${label}</div>
    <div class="value" style="font-size:1.5rem">${fmt(perf[key])}</div>
    <div class="hint">${deltaHtml(perf[key], prev?.[key]) || "this period"}</div></div>` : "";
  return `<section id="report" aria-labelledby="report-h">
  <div class="section-head"><h2 id="report-h">Weekly report</h2>
  <p>${esc(report.period_days ?? 7)}-day summary · copy it anywhere — delivery is up to you</p></div>
  ${perf ? `<div class="grid kpis" style="margin-bottom:1rem">
    ${metric("Impressions", "impressions")}${metric("Call clicks", "call_clicks")}
    ${metric("Direction requests", "direction_requests")}${metric("Website clicks", "website_clicks")}
  </div>` : ""}
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(16rem,100%),1fr))">
    <div class="card"><div class="row" style="justify-content:space-between;margin-bottom:.625rem">
      <h3 style="margin:0;font-size:.95rem">Report text</h3>
      <button type="button" class="btn btn-outline btn-sm" data-copy="report-text">Copy report</button></div>
      <pre id="report-text">${esc(report.text || "")}</pre></div>
    <div class="card"><h3 style="margin-top:0;font-size:.95rem">Top searches</h3>
      ${keywords.length ? `<div class="dist">${keywords.slice(0, 6).map(k => `
        <div class="dist-row"><span style="min-width:9rem">${esc(k.keyword)}</span>
        <span class="bar" aria-hidden="true"><i style="width:${Math.round((num(k.impressions) / maxKw) * 100)}%"></i></span>
        <span>${fmt(k.impressions)}</span></div>`).join("")}</div>`
      : `<p class="muted small">No keyword data for this period.</p>`}</div>
  </div></section>`;
}

function onboardingSection({ onboarding }) {
  if (!onboarding) return "";
  const steps = Array.isArray(onboarding.steps) ? onboarding.steps : [];
  const done = steps.filter(s => s.done).length;
  return `<section id="onboarding" aria-labelledby="onboarding-h">
  <div class="section-head"><h2 id="onboarding-h">Onboarding</h2>
  <p>${esc(onboarding.label || onboarding.client_id || "Client")} · ${esc(onboarding.progress || `${done}/${steps.length}`)} complete</p></div>
  <div class="card">
    <div class="row" style="margin-bottom:1rem">
      <span class="bar" role="progressbar" aria-label="Onboarding progress" aria-valuemin="0"
        aria-valuemax="${steps.length}" aria-valuenow="${done}">
        <i style="width:${steps.length ? Math.round((done / steps.length) * 100) : 0}%"></i></span>
      ${onboarding.ready ? pill("Ready", "green") : pill("In progress", "blue")}
    </div>
    <ol class="steps">${steps.map(s => `<li>
      <span class="step-icon ${s.done ? "done" : ""}" aria-hidden="true">${s.done ? "✓" : "·"}</span>
      <span><strong>${esc(s.label)}</strong>
      <span class="sr-only">(${s.done ? "done" : "not done"})</span>
      ${!s.done && s.next ? `<br><span class="muted small">${esc(s.next)}</span>` : ""}</span></li>`).join("")}
    </ol>
    ${onboarding.next_step ? `<p class="small" style="margin:1rem 0 0"><strong>Next step:</strong>
      ${esc(onboarding.next_step)}</p>` : ""}
  </div></section>`;
}

/**
 * Render the dashboard. All inputs optional except report/audit/drafts
 * (kept for backward compatibility); reviews/clients/approvals/onboarding
 * enrich the page when provided. Everything interpolated is escaped.
 */
export function dashboardHtml({ report = {}, audit = {}, drafts = {}, reviews = [],
  clients = [], approvals = null, onboarding = null, mode = "demo" } = {}) {
  const safeReviews = Array.isArray(reviews) ? reviews : [];
  const safeDrafts = { count: drafts?.count ?? (drafts?.drafts?.length || 0),
    drafts: Array.isArray(drafts?.drafts) ? drafts.drafts : [] };
  const queue = Array.isArray(approvals) ? approvals
    : safeDrafts.drafts.map(d => ({ tool: "gbp_reply_review", stars: d.stars,
        reviewer: d.reviewer, summary: d.draft }));
  const label = report.label || DEMO_CLIENT.label;
  const nav = [["overview", "Overview"], ["reviews", "Reviews"], ["approvals", "Approvals"],
    ["clients", "Clients"], ["report", "Weekly report"], ["onboarding", "Onboarding"]];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="description" content="${esc(APP_NAME)} dashboard — ${esc(APP_TAGLINE)}">
<title>Dashboard — ${esc(APP_NAME)}</title><style>${DASHBOARD_CSS}</style></head>
<body>
<a class="skip" href="#main">Skip to content</a>
<div class="layout">
<aside class="sidebar">
  <div class="brand"><span class="logo" aria-hidden="true">OG</span>
    <span>${esc(APP_NAME)}<small>Google Business Profile, approval-gated</small></span></div>
  <nav class="nav" aria-label="Dashboard sections">
    ${nav.map(([id, text]) => `<a href="#${id}">${text}${id === "approvals"
      ? ` <span class="badge badge-amber count" data-pending-count>${queue.length}</span>` : ""}</a>`).join("")}
  </nav>
  <div class="side-foot">
    <span>v${esc(VERSION)} · runs on Cloudflare Workers + D1</span>
    <span><a href="/docs">API / MCP docs</a> · <a href="/demo">Demo JSON</a> · <a href="/health">Health</a></span>
    <span>Not affiliated with Google.</span>
  </div>
</aside>
<main id="main">
  <div class="topbar">
    <h1>Dashboard</h1>${mode === "demo" ? pill("Demo mode", "blue") : ""}
    <span class="spacer"></span>
    <button type="button" class="btn btn-outline btn-sm" id="theme-toggle" aria-pressed="false">Dark mode</button>
    <p class="sub">${esc(label)} — reviews, approvals, clients and the weekly report in one place.</p>
  </div>
  ${mode === "demo" ? `<div class="banner" role="note"><strong>Sample data</strong>
    <span>This public page shows a fictional café. No Google account, no secrets, nothing posts.
    This demo uses fictional sample data. Real client data lives in the authenticated dashboard and MCP tools.</span></div>` : ""}
  <p class="sr-only" id="live" role="status" aria-live="polite"></p>
  ${overviewSection({ report, audit, reviews: safeReviews })}
  ${reviewsSection({ reviews: safeReviews, drafts: safeDrafts })}
  ${approvalsSection({ approvals: queue })}
  ${clientsSection({ clients: Array.isArray(clients) ? clients : [] })}
  ${reportSection({ report })}
  ${onboardingSection({ onboarding })}
  <footer>${esc(APP_NAME)} — ${esc(APP_TAGLINE)} Every reply, post and profile edit is approved
  by a person before it goes live. Not affiliated with Google.</footer>
</main>
</div>
<script>${CLIENT_JS}</script>
</body></html>`;
}

/** Demo dashboard assembled from sample data only — zero secrets, no network. */
export function demoDashboardHtml() {
  const reviews = demoReviews;
  const audit = profileAudit({ location: demoLocation, media: demoMedia, posts: demoPosts, reviews });
  const report = weeklyReport({ label: DEMO_CLIENT.label, reviews,
    performance: demoPerformance, keywords: demoKeywords,
    posts: demoPosts, completeness: audit.completeness });
  return dashboardHtml({
    report,
    audit,
    drafts: bulkDrafts(reviews, { business_name: "Demo Café" }),
    reviews: reviews.map(compactReview)
      .sort((a, b) => (a.replied - b.replied) || ((a.stars ?? 9) - (b.stars ?? 9))),
    clients: demoClients,
    onboarding: onboardingStatus({
      client: { id: "demo", label: DEMO_CLIENT.label, revoked: 0 },
      token: { token_warning: null, app_status: "demo" },
      accounts: [{ name: "accounts/demo" }], locations: [demoLocation], reviewsOk: true }),
    mode: "demo",
  });
}
