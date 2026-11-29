// Mobile Portrait Reonic Site Visit Copilot Mockup Logic (390x844 @ 2x DPR)

const INITIAL_DUMP_PHOTOS = [
  { file: "Gemini_Generated_Image_hsizg1hsizg1hsiz.jpeg", label: "meter_wood.jpg" },
  { file: "Gemini_Generated_Image_j2dsl7j2dsl7j2ds.jpeg", label: "annex_roof.jpg" },
  { file: "Gemini_Generated_Image_xue694xue694xue6.jpeg", label: "boiler_tank.jpg" },
  { file: "Gemini_Generated_Image_fyapcnfyapcnfyap.jpeg", label: "roof_blur.jpg" },
  { file: "Gemini_Generated_Image_qodve7qodve7qodv.jpeg", label: "side_lawn.jpg" },
  { file: "Gemini_Generated_Image_lqvh9llqvh9llqvh.jpeg", label: "ev_wallbox.jpg" },
];

const state = {
  ingested: false,
  meterResolved: false,
  asbestosResolved: false,
  tankConfirmed: false,
  hakUploaded: false,
};

const $ = (id) => document.getElementById(id);

function setQuotePill(mode, text) {
  $("quote-pill").className = `quote-pill state-${mode}`;
  $("quote-pill-text").textContent = text;
}

function updateKPIs() {
  if (!state.ingested) return;

  const highFlags =
    (state.meterResolved ? 0 : 1) +
    (state.asbestosResolved ? 0 : 1) +
    (state.hakUploaded ? 0 : 1);
  const conflicts = state.tankConfirmed ? 0 : 1;
  const missing = state.hakUploaded ? 0 : 1;

  const filled = 14 + (state.tankConfirmed ? 1 : 0) + (state.hakUploaded ? 1 : 0);
  const pct = Math.round((filled / 16) * 100);

  $("kpi-high").textContent = String(highFlags);
  $("kpi-conflict").textContent = String(conflicts);
  $("kpi-missing").textContent = String(missing);
  $("kpi-filled").textContent = `${filled}/16`;
  $("kpi-pct").textContent = `${pct}%`;
  $("kpi-bar").style.width = `${pct}%`;

  const cf = $("count-flags");
  cf.textContent = String(highFlags);
  cf.className = `nav-badge ${highFlags === 0 ? "nb-green" : "nb-red"}`;

  const cc = $("count-conflict");
  cc.textContent = String(conflicts);
  cc.className = `nav-badge ${conflicts === 0 ? "nb-green" : "nb-amber"}`;

  const cm = $("count-missing");
  cm.textContent = String(missing);
  cm.className = `nav-badge ${missing === 0 ? "nb-green" : "nb-blue"}`;

  if (highFlags === 0 && conflicts === 0 && missing === 0) {
    setQuotePill("ready", "READY FOR QUOTE");
    $("ready-banner").classList.remove("hidden");
  } else {
    setQuotePill("blocked", `NOT READY (${highFlags} HIGH)`);
  }
}

function switchTab(tabName) {
  if (!state.ingested) return;
  $("view-intake").classList.add("hidden");
  ["flags", "conflict", "missing"].forEach((t) => {
    $(`panel-${t}`).classList.toggle("hidden", t !== tabName);
    $(`tab-${t}`).classList.toggle("active", t === tabName);
  });
  $("screen-body").scrollTop = 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runIngestAnimation() {
  if (state.ingested) return;
  $("dropzone").classList.add("hidden");
  $("ingest-stage").classList.remove("hidden");
  $("latency-chip").textContent = "Running...";

  const grid = $("ingest-files");
  grid.innerHTML = "";
  for (const photo of INITIAL_DUMP_PHOTOS) {
    const el = document.createElement("div");
    el.className = "pthumb";
    el.innerHTML = `
      <img src="/fixtures-images/${photo.file}" alt="${photo.label}" />
      <div class="pthumb-cap">${photo.label}</div>
    `;
    grid.appendChild(el);
  }

  for (const el of Array.from(grid.children)) {
    await sleep(240);
    el.classList.add("shown");
  }
  await sleep(220);
  $("transcript-row").classList.remove("hidden");

  const steps = Array.from(document.querySelectorAll(".pipe-item"));
  const timings = [
    { ms: 800, label: "142 ms" },
    { ms: 800, label: "118 ms" },
    { ms: 750, label: "44 ms" },
    { ms: 750, label: "96 ms" },
  ];

  for (let i = 0; i < steps.length; i++) {
    const row = steps[i];
    row.classList.add("running");
    row.querySelector(".p-time").textContent = "Running";
    await sleep(timings[i].ms);
    row.classList.remove("running");
    row.classList.add("done");
    row.querySelector(".p-dot").textContent = "✓";
    row.querySelector(".p-time").textContent = timings[i].label;
  }

  await sleep(320);
  state.ingested = true;
  $("latency-chip").textContent = "⚡ 400 ms";
  $("latency-chip").className = "chip chip-fast";
  $("bottom-nav").classList.remove("disabled");
  switchTab("flags");
  updateKPIs();
}

function spotlightCard(cardId) {
  document.querySelectorAll(".mcard").forEach((c) => c.classList.remove("spotlight"));
  if (cardId) {
    const el = $(cardId);
    if (el) {
      el.classList.add("spotlight");
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
}

function resolveMeter() {
  state.meterResolved = true;
  $("card-meter").classList.add("resolved");
  const btn = $("btn-resolve-meter");
  btn.textContent = "✓ €3,500 Line Item Added";
  btn.className = "mbtn mbtn-done mbtn-block";
  updateKPIs();
}

function resolveAsbestos() {
  state.asbestosResolved = true;
  $("card-asbestos").classList.add("resolved");
  const btn = $("btn-resolve-asbestos");
  btn.textContent = "✓ Flagged for Asbestos Lab";
  btn.className = "mbtn mbtn-done mbtn-block";
  updateKPIs();
}

function confirmTankEvidence() {
  state.tankConfirmed = true;
  $("card-conflict").classList.add("resolved");
  $("conflict-tag").className = "mtag mtag-green";
  $("conflict-tag").textContent = "OVERRIDDEN · CITED";
  const btn = $("btn-confirm-tank");
  btn.textContent = "✓ Confirmed: 200 L Tank";
  btn.className = "mbtn mbtn-done mbtn-block";
  $("override-note").classList.remove("hidden");

  const chk = $("chk-tank");
  chk.className = "cl-row ok";
  chk.innerHTML = "<span>✓</span> Hot Water Supply <em>200 L Tank</em>";
  updateKPIs();
}

function uploadHakPhoto() {
  state.hakUploaded = true;
  const card = $("card-hak");
  card.classList.remove("sev-high");
  card.classList.add("resolved");

  $("hak-tag").className = "mtag mtag-green";
  $("hak-tag").textContent = "VERIFIED LIVE";
  $("hak-pill").className = "mpill mpill-green";
  $("hak-pill").textContent = "FILLED";

  $("hak-empty-box").classList.add("hidden");
  $("hak-filled-box").classList.remove("hidden");

  const chk = $("chk-hak");
  chk.className = "cl-row ok";
  chk.innerHTML = "<span>✓</span> Connection Box (HAK) <em>Verified</em>";
  updateKPIs();

  // Scroll smoothly to reveal the READY FOR QUOTE closer card cleanly
  setTimeout(() => {
    const body = $("screen-body");
    body.scrollTo({ top: body.scrollHeight, behavior: "smooth" });
  }, 220);
}

// Wire interactions
$("btn-load-dump").addEventListener("click", runIngestAnimation);
$("btn-resolve-meter").addEventListener("click", resolveMeter);
$("btn-resolve-asbestos").addEventListener("click", resolveAsbestos);
$("btn-confirm-tank").addEventListener("click", confirmTankEvidence);
$("btn-upload-hak").addEventListener("click", uploadHakPhoto);
document.querySelectorAll(".nav-btn").forEach((b) => {
  b.addEventListener("click", () => switchTab(b.dataset.tab));
});

// Touch-tap visual ripple (disappears cleanly between taps so text is never obscured)
const touchDot = $("touch-dot");
let hideTimer = null;

function showTouch(x, y, tapping = false) {
  const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
  touchDot.style.left = `${x / z}px`;
  touchDot.style.top = `${y / z}px`;
  touchDot.classList.add("visible");
  touchDot.classList.toggle("tapping", tapping);
  if (hideTimer) clearTimeout(hideTimer);
  if (!tapping) {
    hideTimer = setTimeout(() => touchDot.classList.remove("visible"), 450);
  }
}

window.addEventListener("mousedown", (e) => showTouch(e.clientX, e.clientY, true));
window.addEventListener("mouseup", (e) => showTouch(e.clientX, e.clientY, false));

window.__demoHooks = {
  spotlightCard,
  switchTab,
  scrollBody: (top) => $("screen-body").scrollTo({ top, behavior: "smooth" }),
  hideTouch: () => touchDot.classList.remove("visible"),
};
