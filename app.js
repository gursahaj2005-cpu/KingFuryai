/* ============================================================
   KingFuryAI — frontend application
   - SPA routing (home / workspace / pricing / account)
   - Credit system (100 free, 1 per task) with localStorage
   - Chat / Image / Video generation
   - Razorpay subscription checkout (via secure backend)
   Works with the backend (server.js) OR standalone (direct fallback).
   ============================================================ */
(function () {
  "use strict";

  // Global fallback: if a payment logo image fails to load, replace it with its text label
  window.pmFallback = function (img) {
    try {
      var s = document.createElement("span");
      s.className = "pm-txt";
      s.textContent = img.getAttribute("alt") || "";
      if (img.parentNode) img.parentNode.replaceChild(s, img);
    } catch (e) { /* no-op */ }
  };

  // ---------------- Config / constants ----------------
  const FREE_CREDITS = 100;
  const COST_PER_TASK = 1;
  const PLANS = {
    monthly: { id: "monthly", label: "Pro Monthly", priceText: "$2", credits: 10000 },
    yearly:  { id: "yearly",  label: "Pro Yearly",  priceText: "$15", credits: 100000 },
  };

  // ---------------- State ----------------
  const store = {
    get credits() { return Number(localStorage.getItem("kf_credits") ?? FREE_CREDITS); },
    set credits(v) { localStorage.setItem("kf_credits", String(Math.max(0, v))); },
    get plan() { return localStorage.getItem("kf_plan") || "Free"; },
    set plan(v) { localStorage.setItem("kf_plan", v); },
    get tasks() { return Number(localStorage.getItem("kf_tasks") ?? 0); },
    set tasks(v) { localStorage.setItem("kf_tasks", String(v)); },
    get ledger() { try { return JSON.parse(localStorage.getItem("kf_ledger")) || []; } catch { return []; } },
    set ledger(v) { localStorage.setItem("kf_ledger", JSON.stringify(v.slice(0, 30))); },
  };
  // Initialise credits on first visit
  if (localStorage.getItem("kf_credits") === null) store.credits = FREE_CREDITS;

  const state = { mode: "chat", busy: false, sessions: [], current: null, serverCfg: null, pendingPlan: null, user: null, authMode: "signup" };

  const $ = (id) => document.getElementById(id);
  const qsa = (s) => Array.from(document.querySelectorAll(s));

  const MODE_META = {
    chat: { title: "Chat / Q&amp;A", desc: "Ask anything — KingFuryAI will answer.", placeholder: "Message KingFuryAI...",
      suggestions: [["Explain quantum computing","in simple terms"],["Write a Python function","to check if a number is prime"],
        ["Plan a 3-day trip","to Tokyo on a budget"],["Summarize","the theory of relativity"]] },
    image: { title: "Image Generation", desc: "Describe an image and KingFuryAI creates it.", placeholder: "Describe the image you want...",
      suggestions: [["A cyberpunk city","at night, neon, rain"],["A cute robot","watering plants, pixar style"],
        ["Majestic lion","in the savanna at golden hour"],["Futuristic sports car","studio lighting"]] },
    video: { title: "Video Generation", desc: "Describe a scene — KingFuryAI builds an animated clip.", placeholder: "Describe the video scene...",
      suggestions: [["Waves crashing","on a tropical beach at sunset"],["A spaceship","through an asteroid field"],
        ["Northern lights","over snowy mountains"],["A blooming flower","time-lapse macro"]] },
  };

  // ---------------- Init ----------------
  async function init() {
    bindNav();
    bindWorkspace();
    bindPricing();
    bindAccount();
    bindCheckout();
    bindAuth();
    renderCredits();
    renderSuggestions();
    loadSessions();
    await loadServerConfig();
    await loadUser();
    // open workspace if hash present
    routeFromHash();
    window.addEventListener("hashchange", routeFromHash);
  }

  async function loadServerConfig() {
    try {
      const r = await fetch("/api/config");
      if (r.ok) state.serverCfg = await r.json();
    } catch { state.serverCfg = null; } // standalone mode
    populateModels();
  }

  function populateModels() {
    const sel = $("chatModel");
    const hint = $("modelHint");
    sel.innerHTML = "";
    const cfg = state.serverCfg;
    if (cfg && cfg.models && cfg.models.length) {
      // Premium (top) models first
      cfg.models.sort((a, b) => (a.tier === "premium" ? -1 : 1) - (b.tier === "premium" ? -1 : 1));
      cfg.models.forEach((m) => {
        const o = document.createElement("option");
        o.value = m.id;
        o.textContent = m.label + (m.tier === "premium" ? " ★" : "");
        sel.appendChild(o);
      });
      sel.value = cfg.defaultModel || cfg.models[0].id;
      const provider = cfg.aiProvider === "nvidia" ? "NVIDIA" : cfg.aiProvider === "openai" ? "OpenAI" : "Free";
      hint.textContent = `Powered by ${provider} · ★ = top model`;
    } else {
      // Standalone (no backend): single free model
      const o = document.createElement("option");
      o.value = "free"; o.textContent = "Standard (Free)";
      sel.appendChild(o);
      hint.textContent = "Free model · run with the backend for top NVIDIA models";
    }
  }

  // ---------------- Routing ----------------
  function go(view) {
    const target = $("view-" + view);
    if (!target) return; // guard against unknown views
    qsa(".view").forEach((v) => v.classList.remove("active"));
    target.classList.add("active");
    qsa(".nav-links a").forEach((a) => a.classList.toggle("active", a.dataset.nav === view));
    window.scrollTo(0, 0);
    if (view === "account") renderAccount();
    location.hash = view;
  }
  function routeFromHash() {
    const v = (location.hash || "#home").slice(1);
    if ($("view-" + v)) go(v);
  }
  function bindNav() {
    qsa("[data-nav]").forEach((el) => el.addEventListener("click", (e) => {
      e.preventDefault();
      const target = el.dataset.nav;
      if (target === "about-scroll") {
        go("home");
        setTimeout(() => { const a = $("about"); if (a) a.scrollIntoView({ behavior: "smooth" }); }, 60);
      } else {
        go(target);
      }
      $("wsSidebar").classList.remove("open");
    }));
    $("menuToggle").addEventListener("click", () => $("wsSidebar").classList.toggle("open"));
  }

  // ---------------- Credits ----------------
  function renderCredits() {
    const c = store.credits;
    $("creditCount").textContent = c.toLocaleString();
    $("creditCountSide").textContent = c.toLocaleString();
    $("composerCredits").textContent = c.toLocaleString();
    const badge = $("planBadge");
    badge.textContent = store.plan;
    badge.classList.toggle("pro", store.plan !== "Free");
  }
  function addLedger(text, delta) {
    const l = store.ledger;
    l.unshift({ text, delta, at: Date.now() });
    store.ledger = l;
  }
  function chargeCredit(taskLabel) {
    if (store.credits < COST_PER_TASK) return false;
    store.credits = store.credits - COST_PER_TASK;
    store.tasks = store.tasks + 1;
    addLedger(taskLabel, -COST_PER_TASK);
    renderCredits();
    return true;
  }
  function grantCredits(amount, planLabel) {
    store.credits = store.credits + amount;
    store.plan = planLabel;
    addLedger(`Purchased ${planLabel}`, +amount);
    renderCredits();
  }

  // ---------------- Workspace ----------------
  function bindWorkspace() {
    $("sendBtn").addEventListener("click", handleSend);
    $("promptInput").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); } });
    $("promptInput").addEventListener("input", autoGrow);
    qsa(".mode-item").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
    $("newChatBtn").addEventListener("click", newSession);
    $("wsMenuToggle").addEventListener("click", () => $("wsSidebar").classList.toggle("open"));
  }

  function setMode(mode) {
    state.mode = mode;
    const m = MODE_META[mode];
    $("modeTitle").innerHTML = m.title;
    $("modeDesc").textContent = m.desc;
    $("promptInput").placeholder = m.placeholder;
    qsa(".mode-item").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
    $("chatOptions").hidden = mode !== "chat";
    $("imageOptions").hidden = mode !== "image";
    $("videoOptions").hidden = mode !== "video";
    renderSuggestions();
    $("wsSidebar").classList.remove("open");
  }

  function renderSuggestions() {
    const el = $("suggestions");
    el.innerHTML = "";
    MODE_META[state.mode].suggestions.forEach(([t, s]) => {
      const b = document.createElement("button");
      b.className = "suggestion";
      b.innerHTML = `<strong>${esc(t)}</strong><span>${esc(s)}</span>`;
      b.addEventListener("click", () => { $("promptInput").value = `${t} ${s}`; autoGrow(); handleSend(); });
      el.appendChild(b);
    });
  }

  async function handleSend() {
    const text = $("promptInput").value.trim();
    if (!text || state.busy) return;

    if (store.credits < COST_PER_TASK) {
      toast("Out of credits! Upgrade to continue.", "err");
      go("pricing");
      return;
    }

    ensureSession();
    hideWelcome();
    addMessage("user", text);
    $("promptInput").value = "";
    autoGrow();
    setBusy(true);

    try {
      if (state.mode === "chat") await runChat(text);
      else if (state.mode === "image") await runImage(text);
      else await runVideo(text);
      // charge only after a task is produced successfully
      chargeCredit(`${capitalize(state.mode)} task`);
    } catch (err) {
      console.error(err);
      addBot("⚠️ " + (err.message || "Something went wrong") + ". No credit was charged.");
    } finally {
      setBusy(false);
      persistSessions();
    }
  }

  // ---- Chat ----
  async function runChat(text) {
    const bubble = addTypingBot();
    const premium = store.plan !== "Free";
    const selectedModel = $("chatModel") ? $("chatModel").value : undefined;
    const history = (state.current.messages || []).filter((m) => m.type === "text").slice(-10)
      .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.content }));
    const messages = [
      { role: "system", content:
        "You are KingFuryAI, a professional, friendly and highly knowledgeable AI assistant. " +
        "Answer every question quickly, accurately and in a clear, natural way using plain everyday language, " +
        "giving enough context that the meaning is easy to understand and easy to picture. " +
        "Do NOT label your answer with headings or words like 'Definition', 'Explanation', or 'Example' — " +
        "just answer naturally in flowing sentences or simple points. " +
        "Do NOT use programming or coding terms, code, or developer jargon UNLESS the user explicitly asks you to build or write " +
        "a website, an app, or a coding/programming project — only then provide proper, complete code. " +
        "Keep answers concise, well organized and genuinely helpful." },
      ...history,
    ];

    let answer = "";
    // Try backend first
    try {
      const r = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages, premium, model: selectedModel }),
      });
      if (r.ok) { answer = (await r.json()).text || ""; }
      else throw new Error("backend");
    } catch {
      // Standalone fallback: call Pollinations directly
      const r2 = await fetch("https://text.pollinations.ai/", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages, model: "openai" }),
      });
      answer = (await r2.text()).trim();
    }
    if (!answer) throw new Error("Empty response from AI");
    typeOut(bubble, answer);
    recordBot(answer, "text");
  }

  // ---- Image ----
  async function runImage(text) {
    const style = $("imageStyle").value;
    const [w, h] = $("imageSize").value.split("x");
    const imgModel = $("imageModel") ? $("imageModel").value : "flux";
    const prompt = style ? `${text}, ${style}` : text;
    const { bubble, nameEl } = addBotShell();
    nameEl.textContent = "KingFuryAI · Image";
    bubble.innerHTML = `<span class="typing"><span></span><span></span><span></span></span> Painting your ${w}×${h} image...`;

    let url;
    try {
      const r = await fetch("/api/image", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, width: w, height: h, model: imgModel }) });
      if (r.ok) url = (await r.json()).url; else throw new Error("backend");
    } catch {
      const seed = Math.floor(Math.random() * 1e9);
      url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(prompt) + `?width=${w}&height=${h}&seed=${seed}&model=${encodeURIComponent(imgModel)}&nologo=true`;
    }

    await loadImage(url);
    bubble.innerHTML = "";
    const img = document.createElement("img"); img.className = "gen-image"; img.src = url; img.alt = text;
    bubble.appendChild(img);
    const actions = document.createElement("div"); actions.className = "media-actions";
    actions.innerHTML = `<a href="${url}" download="kingfuryai-image.png" target="_blank" rel="noopener">⬇ Download</a><a href="${url}" target="_blank" rel="noopener">↗ Open</a>`;
    const regen = document.createElement("button"); regen.textContent = "↻ Regenerate";
    regen.addEventListener("click", () => { $("promptInput").value = text; handleSend(); });
    actions.appendChild(regen);
    bubble.appendChild(actions);
    recordBot("[image] " + text, "image");
    scrollDown();
  }

  // ---- Video ----
  async function runVideo(text) {
    const frameCount = parseInt($("videoFrames").value, 10) || 8;
    const speed = parseInt($("videoSpeed").value, 10) || 400;
    const vidModel = $("videoModel") ? $("videoModel").value : "flux";
    const [W, H] = ($("videoRes") ? $("videoRes").value : "640x360").split("x").map(Number);
    const { bubble, nameEl } = addBotShell();
    nameEl.textContent = "KingFuryAI · Video";
    bubble.innerHTML = `<span class="typing"><span></span><span></span><span></span></span> Generating <span class="fc">0</span>/${frameCount} frames at ${W}×${H}...`;
    const counter = bubble.querySelector(".fc");
    const frames = [];
    for (let i = 0; i < frameCount; i++) {
      const seed = 1000 + i * 7;
      const motion = motionPhrase(text, i, frameCount);
      const url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(motion) + `?width=${W}&height=${H}&seed=${seed}&model=${encodeURIComponent(vidModel)}&nologo=true`;
      frames.push(await loadImage(url));
      if (counter) counter.textContent = String(i + 1);
    }
    bubble.innerHTML = "";
    const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H; canvas.className = "video-canvas";
    bubble.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    let idx = 0, playing = true;
    const fontSize = Math.max(12, Math.round(H / 26));
    function draw() {
      ctx.drawImage(frames[idx], 0, 0, W, H);
      ctx.fillStyle = "rgba(0,0,0,.45)"; ctx.fillRect(0, H - (fontSize + 14), W, fontSize + 14);
      ctx.fillStyle = "#fff"; ctx.font = fontSize + "px Plus Jakarta Sans, sans-serif";
      ctx.fillText("KingFuryAI · " + text.slice(0, 56), 12, H - 10);
    }
    draw();
    setInterval(() => { if (playing) { idx = (idx + 1) % frames.length; draw(); } }, speed);
    const actions = document.createElement("div"); actions.className = "media-actions";
    const playBtn = document.createElement("button"); playBtn.textContent = "⏸ Pause";
    playBtn.addEventListener("click", () => { playing = !playing; playBtn.textContent = playing ? "⏸ Pause" : "▶ Play"; });
    const dl = document.createElement("button"); dl.textContent = "⬇ Download frames";
    dl.addEventListener("click", () => frames.forEach((im, i) => {
      const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext("2d").drawImage(im, 0, 0);
      const a = document.createElement("a"); a.href = c.toDataURL("image/png"); a.download = `frame-${String(i+1).padStart(2,"0")}.png`; a.click();
    }));
    actions.appendChild(playBtn); actions.appendChild(dl);
    bubble.appendChild(actions);
    recordBot("[video] " + text, "video");
    scrollDown();
  }
  function motionPhrase(text, i, total) {
    const cams = ["wide establishing shot","slow camera push in","medium shot, slight pan","closer view, motion blur","dynamic angle, depth of field","cinematic close-up"];
    return `${text}, cinematic film still, ${cams[i % cams.length]}, ${i/Math.max(1,total-1) < .5 ? "early moment" : "later moment"}, consistent style, high detail`;
  }

  // ---------------- Messages ----------------
  function addMessage(role, content, type = "text") {
    const { bubble, nameEl } = addShell(role);
    nameEl.textContent = role === "user" ? "You" : "KingFuryAI";
    bubble.textContent = content;
    recordMsg(role, content, type);
    scrollDown();
    return bubble;
  }
  function addShell(role) {
    const wrap = document.createElement("div"); wrap.className = "msg " + role;
    const avatar = document.createElement("div"); avatar.className = "avatar"; avatar.textContent = role === "user" ? "🧑" : "⚡";
    const col = document.createElement("div"); col.className = "col";
    const nameEl = document.createElement("div"); nameEl.className = "name";
    const bubble = document.createElement("div"); bubble.className = "bubble";
    col.appendChild(nameEl); col.appendChild(bubble);
    wrap.appendChild(avatar); wrap.appendChild(col);
    $("conversation").appendChild(wrap);
    return { wrap, bubble, nameEl };
  }
  function addBotShell() { return addShell("bot"); }
  function addBot(text) { const { bubble, nameEl } = addBotShell(); nameEl.textContent = "KingFuryAI"; bubble.textContent = text; scrollDown(); }
  function addTypingBot() { const { bubble, nameEl } = addBotShell(); nameEl.textContent = "KingFuryAI";
    bubble.innerHTML = `<span class="typing"><span></span><span></span><span></span></span>`; scrollDown(); return bubble; }
  function typeOut(bubble, text) {
    bubble.textContent = ""; let i = 0; const sp = text.length > 400 ? 4 : 12;
    clearInterval(bubble._t);
    bubble._t = setInterval(() => { bubble.textContent = text.slice(0, i); i += Math.max(1, Math.round(text.length/120)); scrollDown();
      if (i >= text.length) { bubble.textContent = text; clearInterval(bubble._t); } }, sp);
  }

  // ---------------- Sessions ----------------
  function ensureSession() { if (!state.current) { state.current = { id: Date.now(), mode: state.mode, title: "", messages: [] }; state.sessions.unshift(state.current); } }
  function recordMsg(role, content, type) { if (!state.current) return; state.current.messages.push({ role, content, type });
    if (!state.current.title && role === "user") { state.current.title = content.slice(0, 38); renderHistory(); } }
  function recordBot(content, type) { recordMsg("bot", content, type); }
  function newSession() { state.current = null; const c = $("conversation"); c.innerHTML = ""; c.appendChild($("wsWelcome")); $("wsWelcome").style.display = ""; $("wsSidebar").classList.remove("open"); }
  function renderHistory() {
    const ul = $("historyList"); ul.innerHTML = "";
    state.sessions.slice(0, 15).forEach((s) => {
      const li = document.createElement("li");
      li.textContent = `${s.mode === "image" ? "🎨" : s.mode === "video" ? "🎬" : "💬"} ${s.title || "Untitled"}`;
      li.addEventListener("click", () => loadSession(s));
      ul.appendChild(li);
    });
  }
  function loadSession(s) {
    state.current = s; setMode(s.mode); const c = $("conversation"); c.innerHTML = ""; hideWelcome();
    s.messages.forEach((m) => { const { bubble, nameEl } = addShell(m.type === "text" ? m.role : "bot");
      nameEl.textContent = m.role === "user" ? "You" : "KingFuryAI";
      bubble.textContent = m.type === "text" ? m.content : "↺ " + m.content + "  (re-run prompt to regenerate media)"; });
    scrollDown(); $("wsSidebar").classList.remove("open");
  }
  function persistSessions() { try { localStorage.setItem("kf_sessions", JSON.stringify(state.sessions.slice(0, 20))); } catch {} }
  function loadSessions() { try { const r = localStorage.getItem("kf_sessions"); if (r) { state.sessions = JSON.parse(r); renderHistory(); } } catch {} }

  // ---------------- Pricing / Checkout ----------------
  function bindPricing() { qsa("[data-buy]").forEach((b) => b.addEventListener("click", () => openCheckout(b.dataset.buy))); }

  function openCheckout(planId) {
    const plan = PLANS[planId];
    if (!plan) return;
    state.pendingPlan = planId;
    $("coPlanName").textContent = plan.label;
    $("coCredits").textContent = plan.credits.toLocaleString() + " credits";
    $("coPrice").textContent = plan.priceText;

    const info = $("payInfo");
    const cfg = state.serverCfg;
    if (cfg && cfg.paymentsEnabled) {
      info.innerHTML = "";
    } else {
      info.innerHTML = `<div class="warn-box">⚠️ <strong>Demo mode:</strong> Razorpay keys are not configured on the server, so this will simulate a successful payment and grant credits. To take real payments, add <code>RAZORPAY_KEY_ID</code> and <code>RAZORPAY_KEY_SECRET</code> to your <code>.env</code> file.</div>`;
    }
    $("checkoutModal").hidden = false;
  }
  function closeCheckout() { $("checkoutModal").hidden = true; }

  function bindCheckout() {
    $("closeCheckout").addEventListener("click", closeCheckout);
    $("checkoutModal").addEventListener("click", (e) => { if (e.target.id === "checkoutModal") closeCheckout(); });
    $("payNowBtn").addEventListener("click", startPayment);
  }

  async function startPayment() {
    const planId = state.pendingPlan;
    const plan = PLANS[planId];
    if (!plan) return;
    const cfg = state.serverCfg;

    // Demo / standalone mode — simulate success
    if (!cfg || !cfg.paymentsEnabled) {
      closeCheckout();
      toast("Processing (demo)...", "ok");
      setTimeout(() => { grantCredits(plan.credits, plan.label); toast(`✅ ${plan.label} activated — ${plan.credits.toLocaleString()} credits added!`, "ok"); go("account"); }, 900);
      return;
    }

    // Real Razorpay flow
    try {
      $("payNowBtn").disabled = true;
      const orderRes = await fetch("/api/razorpay/order", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: planId }),
      });
      const data = await orderRes.json();
      if (!orderRes.ok) throw new Error(data.error || "Order failed");

      const rzp = new Razorpay({
        key: data.keyId,
        order_id: data.order.id,
        amount: data.order.amount,
        currency: data.order.currency,
        name: "KingFuryAI",
        description: plan.label + " subscription",
        theme: { color: "#7c5cff" },
        handler: async function (resp) {
          const verifyRes = await fetch("/api/razorpay/verify", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...resp, plan: planId }),
          });
          const vr = await verifyRes.json();
          if (vr.verified) {
            grantCredits(vr.creditsGranted || plan.credits, plan.label);
            closeCheckout();
            toast(`✅ Payment verified — ${plan.label} activated!`, "ok");
            go("account");
          } else {
            toast("Payment verification failed.", "err");
          }
        },
        modal: { ondismiss: () => { $("payNowBtn").disabled = false; } },
      });
      rzp.on("payment.failed", () => { toast("Payment failed. Please try again.", "err"); $("payNowBtn").disabled = false; });
      rzp.open();
    } catch (err) {
      toast(err.message || "Payment error", "err");
      $("payNowBtn").disabled = false;
    }
  }

  // ---------------- Account ----------------
  function bindAccount() {
    $("resetCreditsBtn").addEventListener("click", () => {
      store.credits = FREE_CREDITS; store.plan = "Free"; store.tasks = 0; store.ledger = [];
      renderCredits(); renderAccount(); toast("Demo credits reset to 100.", "ok");
    });
  }
  function renderAccount() {
    $("acctPlan").textContent = store.plan;
    $("acctCredits").textContent = store.credits.toLocaleString();
    $("acctTasks").textContent = store.tasks.toLocaleString();
    const ul = $("ledgerList");
    const l = store.ledger;
    if (!l.length) { ul.innerHTML = `<li class="ledger-empty">No activity yet.</li>`; return; }
    ul.innerHTML = "";
    l.forEach((e) => {
      const li = document.createElement("li");
      const when = new Date(e.at).toLocaleString();
      li.innerHTML = `<span>${esc(e.text)} · <span style="color:var(--text-faint)">${when}</span></span>
        <span class="${e.delta < 0 ? "amt-minus" : "amt-plus"}">${e.delta < 0 ? "" : "+"}${e.delta}</span>`;
      ul.appendChild(li);
    });
  }

  // ---------------- Auth (sign in / sign up) ----------------
  async function loadUser() {
    // Try server session first (real OAuth); fall back to local demo user
    try {
      const r = await fetch("/api/me");
      if (r.ok) { const d = await r.json(); if (d.user) state.user = d.user; }
    } catch { /* standalone */ }
    if (!state.user) {
      try { const u = JSON.parse(localStorage.getItem("kf_user")); if (u) state.user = u; } catch {}
    }
    renderAuthUI();
  }

  function renderAuthUI() {
    const chip = $("userChip");
    const navBtn = $("authNavBtn");
    if (state.user) {
      chip.hidden = false;
      navBtn.hidden = true;
      $("userName").textContent = state.user.name || "Account";
      const av = $("userAvatar");
      if (state.user.avatar) { av.src = state.user.avatar; av.style.display = ""; }
      else { av.style.display = "none"; }
    } else {
      chip.hidden = true;
      navBtn.hidden = false;
    }
  }

  let pendingOtp = null, pendingPhone = null;

  function bindAuth() {
    $("githubBtn").addEventListener("click", () => startOAuth("github"));
    $("googleBtn").addEventListener("click", () => startOAuth("google"));
    $("logoutBtn").addEventListener("click", logout);
    $("authToggle").addEventListener("click", toggleAuthMode);
    qsa(".auth-tab").forEach((t) => t.addEventListener("click", () => switchAuthTab(t.dataset.authtab)));
    $("emailForm").addEventListener("submit", (e) => { e.preventDefault(); submitEmail(); });
    $("mobileForm").addEventListener("submit", (e) => { e.preventDefault(); submitMobile(); });
    if (location.hash.indexOf("error=") !== -1) setNote("Sign in failed. Please try again.", "err");
    applyAuthMode();
  }

  function setNote(msg, kind) { const n = $("authNote"); n.textContent = msg || ""; n.className = "auth-note " + (kind || ""); }

  function switchAuthTab(tab) {
    qsa(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.authtab === tab));
    $("emailForm").hidden = tab !== "email";
    $("mobileForm").hidden = tab !== "mobile";
    setNote("");
  }

  function toggleAuthMode() {
    state.authMode = state.authMode === "signup" ? "signin" : "signup";
    applyAuthMode();
  }

  function applyAuthMode() {
    const signup = state.authMode === "signup";
    $("authTitle").textContent = signup ? "Create your account" : "Welcome back";
    $("authSub").innerHTML = signup
      ? "Sign up to get <strong>100 free credits</strong> and start creating."
      : "Sign in to continue to your workspace.";
    $("authToggleText").innerHTML = signup
      ? 'Already have an account? <a id="authToggle">Sign in</a>'
      : 'New here? <a id="authToggle">Create an account</a>';
    $("authToggle").addEventListener("click", toggleAuthMode); // element was replaced
    $("emailName").hidden = !signup;                 // full name only for sign up
    $("emailSubmit").textContent = signup ? "Sign up" : "Sign in";
    resetMobile();
    setNote("");
  }

  // --- Local account store (demo; a real app would use a server + database) ---
  function accounts() { try { return JSON.parse(localStorage.getItem("kf_accounts")) || {}; } catch { return {}; } }
  function saveAccounts(a) { localStorage.setItem("kf_accounts", JSON.stringify(a)); }
  function hashPass(s) { let h = 0; for (let i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) | 0; } return "h" + h; }

  function submitEmail() {
    const email = $("emailInput").value.trim().toLowerCase();
    const pass = $("passwordInput").value;
    const name = $("emailName").value.trim();
    const signup = state.authMode === "signup";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setNote("Please enter a valid email address.", "err");
    if (pass.length < 6) return setNote("Password must be at least 6 characters.", "err");
    const accs = accounts();
    if (signup) {
      if (accs[email]) return setNote("An account with this email already exists. Try signing in.", "err");
      accs[email] = { name: name || email.split("@")[0], pass: hashPass(pass) };
      saveAccounts(accs);
      finishAuth({ id: "em_" + email, name: accs[email].name, avatar: "", provider: "email", email });
    } else {
      if (!accs[email] || accs[email].pass !== hashPass(pass)) return setNote("Invalid email or password.", "err");
      finishAuth({ id: "em_" + email, name: accs[email].name, avatar: "", provider: "email", email });
    }
  }

  function resetMobile() {
    pendingOtp = null; pendingPhone = null;
    if ($("otpRow")) $("otpRow").hidden = true;
    if ($("mobileSubmit")) $("mobileSubmit").textContent = "Send OTP";
    if ($("otpInput")) $("otpInput").value = "";
  }

  function submitMobile() {
    const num = $("mobileInput").value.trim().replace(/[\s-]/g, "");
    const cc = $("countryCode").value;
    if (!pendingOtp) {
      if (!/^\d{6,14}$/.test(num)) return setNote("Please enter a valid mobile number.", "err");
      pendingPhone = cc + " " + num;
      pendingOtp = String(Math.floor(100000 + Math.random() * 900000));
      $("otpRow").hidden = false;
      $("mobileSubmit").textContent = "Verify & Continue";
      // A live app sends this via an SMS provider (Twilio/Firebase). In demo we display it.
      setNote("Demo OTP for " + pendingPhone + " is " + pendingOtp + " — enter it above.", "ok");
    } else {
      const otp = $("otpInput").value.trim();
      if (otp !== pendingOtp) return setNote("Incorrect OTP. Please try again.", "err");
      const phone = pendingPhone;
      resetMobile();
      finishAuth({ id: "mo_" + phone.replace(/\D/g, ""), name: phone, avatar: "", provider: "mobile", phone });
    }
  }

  function finishAuth(user) {
    state.user = user;
    localStorage.setItem("kf_user", JSON.stringify(user));
    renderAuthUI();
    ["emailInput", "passwordInput", "emailName", "mobileInput", "otpInput"].forEach((id) => { const el = $(id); if (el) el.value = ""; });
    setNote("");
    toast("Welcome, " + (user.name || "user") + "!", "ok");
    go("account");
  }

  function startOAuth(provider) {
    const cfg = state.serverCfg;
    const available = cfg && cfg.authProviders && cfg.authProviders[provider];
    if (available) {
      // Real OAuth via backend
      window.location.href = "/auth/" + provider;
    } else {
      // Demo mode (offline / no credentials): create a local account, no error
      const demoUser = {
        id: provider + "_demo",
        name: provider === "github" ? "GitHub User" : "Google User",
        avatar: "",
        provider: provider,
        demo: true,
      };
      state.user = demoUser;
      localStorage.setItem("kf_user", JSON.stringify(demoUser));
      renderAuthUI();
      toast(`Signed in with ${provider === "github" ? "GitHub" : "Google"} (demo).`, "ok");
      go("account");
    }
  }

  async function logout() {
    try { await fetch("/auth/logout", { method: "POST" }); } catch {}
    localStorage.removeItem("kf_user");
    state.user = null;
    renderAuthUI();
    toast("Signed out.", "ok");
    go("home");
  }

  // ---------------- Helpers ----------------
  function setBusy(b) { state.busy = b; $("sendBtn").disabled = b; $("statusDot").classList.toggle("busy", b); $("statusText").textContent = b ? "Working..." : "Ready"; }
  function hideWelcome() { $("wsWelcome").style.display = "none"; }
  function scrollDown() { const c = $("conversation"); c.scrollTop = c.scrollHeight; }
  function autoGrow() { const t = $("promptInput"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 180) + "px"; }
  function loadImage(url) { return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = () => rej(new Error("Failed to load media")); i.src = url; }); }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c])); }
  function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  let toastT;
  function toast(msg, kind) { const t = $("toast"); t.textContent = msg; t.className = "toast show " + (kind || ""); t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { t.classList.remove("show"); }, 3200); }

  document.addEventListener("DOMContentLoaded", init);
})();
