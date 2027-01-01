// Self-serve start / onboarding funnel. No data is stored by this page:
// it builds a WhatsApp message locally. Hosted checkout + tenant signup are
// gated on Google verification + payments; this page says so plainly.
import { APP_NAME, PLANS, WHATSAPP_NUMBER } from "./config.mjs";

export function startHtml(planId = "solo") {
  const plan = PLANS.find(p => p.id === planId) || PLANS[0];
  const options = PLANS.map(p =>
    `<label class="plan"><input type="radio" name="plan" value="${p.id}" data-usd="${p.usd}" data-inr="${p.inr}" data-loc="${p.locations}"${p.id === plan.id ? " checked" : ""}>
<span><b>${p.name}</b> — $${p.usd}/mo · ₹${p.inr.toLocaleString("en-IN")}/mo<br><small>${p.blurb} Billed annually.</small></span></label>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Start ${APP_NAME} — self-serve onboarding</title>
<meta name="description" content="Start OpenGBiz hosted: pick a plan, connect your Google Business Profile, approve your first reply drafts.">
<style>
:root{color-scheme:light dark;--bg:#f6f7f4;--fg:#0a0f0d;--muted:#4d5a52;--card:#fff;--border:#dde3dc;--soft:#eef1ec;--green:#0c6b3f;--spring:cubic-bezier(.22,1.25,.36,1)}
@media(prefers-color-scheme:dark){:root{--bg:#070908;--fg:#f2f5f1;--muted:#a7b3aa;--card:#101410;--border:#232b24;--soft:#0c100d;--green:#3dd68c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.55}
.wrap{max-width:880px;margin:0 auto;padding:28px 20px 64px}a{color:inherit}
.logo{display:inline-flex;align-items:center;gap:10px;font-weight:780;letter-spacing:-.02em;text-decoration:none;font-size:19px}.mark{width:34px;height:34px;color:var(--fg)}.rise{animation:rise .8s var(--spring) both}@keyframes rise{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:none}}.step{transition:transform .4s var(--spring),box-shadow .4s}.step:hover{transform:translateY(-3px)}.plan{transition:transform .35s var(--spring),border-color .25s}.plan:hover{transform:translateY(-2px)}.btn{transition:transform .35s var(--spring)}.btn:hover{transform:translateY(-2px)}@media(prefers-reduced-motion:reduce){*{animation-duration:.001s!important;transition-duration:.001s!important}}h1{font-size:clamp(30px,5vw,44px);letter-spacing:-.035em;line-height:1.08;margin:28px 0 12px}
.lede{color:var(--muted);font-size:17px;max-width:680px}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:28px 0}
.step{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px}.step b{display:block;margin-bottom:6px}.step p{margin:0;color:var(--muted);font-size:14.5px}
.num{color:var(--green);font-weight:750;font-size:13px;letter-spacing:.05em}
form{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:24px;display:grid;gap:18px}
fieldset{border:0;margin:0;padding:0;display:grid;gap:10px}legend{font-weight:700;margin-bottom:10px}
.plan{display:flex;gap:12px;align-items:flex-start;border:1px solid var(--border);border-radius:12px;padding:14px;cursor:pointer}
.plan:has(input:checked){border:2px solid var(--fg)}small{color:var(--muted)}
label.field{display:grid;gap:7px;font-weight:650}
input[type=text],select{font:inherit;font-size:16px;min-height:48px;padding:0 14px;border:1px solid var(--border);border-radius:10px;background:var(--bg);color:var(--fg);width:100%}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:52px;padding:0 24px;border-radius:10px;border:1px solid var(--green);background:var(--green);color:#fff;font-weight:700;font-size:16.5px;cursor:pointer;width:100%}
.note{color:var(--muted);font-size:14px;margin:0}
.checks{display:grid;gap:9px;color:var(--muted)}.checks b{color:var(--fg)}
:focus-visible{outline:2px solid currentColor;outline-offset:3px}
</style></head><body><main class="wrap">
<a class="logo" href="/"><svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="currentColor"/><path d="M32 9c-8.3 0-15 6.7-15 14.8C17 34.6 32 54 32 54s15-19.4 15-30.2C47 15.7 40.3 9 32 9z" fill="none" stroke="var(--bg)" stroke-width="3.6"/><path d="M24.8 24.6l5 5 9.4-10" fill="none" stroke="#2fbf71" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/></svg>${APP_NAME}</a>
<h1 class="rise">Start in about ten minutes.<br>$0 self-host, hosted from $12.</h1>
<p class="lede">Pick a plan, tell us about the business, and continue on WhatsApp. We confirm your hosted slot and exact total before any payment — online checkout opens once Google verification and payments are live. Nothing on this page is stored; it only prepares your WhatsApp message.</p>
<div class="steps rise" style="animation-delay:.12s">
<div class="step"><span class="num">STEP 1</span><b>Pick a plan</b><p>Solo, Growth or Agency. Approval safety is included on every plan.</p></div>
<div class="step"><span class="num">STEP 2</span><b>Connect Google</b><p>One Allow click on a signed, single-use link. Your profile stays yours; disconnect revokes access.</p></div>
<div class="step"><span class="num">STEP 3</span><b>Choose locations</b><p>We bind only the locations you pick. Nothing else can be read or changed.</p></div>
<div class="step"><span class="num">STEP 4</span><b>Approve first drafts</b><p>First sync pulls reviews and profile health. You approve every reply before it posts.</p></div>
</div>
<form id="start-form" class="rise" style="animation-delay:.2s">
<fieldset><legend>Plan (annual billing)</legend>${options}</fieldset>
<label class="field">Business name<input type="text" id="business" autocomplete="organization" placeholder="e.g. Demo Café" maxlength="80"></label>
<label class="field">City and country<input type="text" id="place" autocomplete="address-level2" placeholder="e.g. Pune, India" maxlength="80"></label>
<label class="field">Locations
<select id="locations"><option>1</option><option>2–5</option><option>6–25</option><option>25+</option></select></label>
<label class="field">Reply language
<select id="language"><option>English</option><option>Hindi</option><option>Hinglish</option><option>Other</option></select></label>
<div class="checks">
<span><b>Approval:</b> always on. AI drafts, you approve every word.</span>
<span><b>Checkout:</b> not taken on this page. We confirm slot + total on WhatsApp first.</span>
<span><b>Self-host instead?</b> Free MIT code on <a href="https://github.com/thatsarpit/opengbiz">GitHub</a>.</span>
</div>
<button class="btn" type="button" id="go">Continue on WhatsApp</button>
<p class="note">Prefer email or a demo first? <a href="/dashboard">Open the live demo</a> or <a href="/">read pricing and FAQ</a>.</p>
</form>
</main>
<script>
document.getElementById("go").addEventListener("click", function () {
  var plan = document.querySelector("input[name=plan]:checked");
  var name = plan.value.charAt(0).toUpperCase() + plan.value.slice(1);
  var lines = [
    "Hi, I want to start OpenGBiz " + name + " ($" + plan.dataset.usd + "/mo, India ₹" + plan.dataset.inr + "/mo).",
    "Business: " + (document.getElementById("business").value.trim() || "__"),
    "City/country: " + (document.getElementById("place").value.trim() || "__"),
    "Locations: " + document.getElementById("locations").value,
    "Reply language: " + document.getElementById("language").value,
    "Please confirm my hosted slot and exact total."
  ];
  window.location.href = "https://wa.me/${WHATSAPP_NUMBER}?text=" + encodeURIComponent(lines.join("\\n"));
});
</script></body></html>`;
}
