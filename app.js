/* ============================================================
   KingFuryAI — front-end logic
   - Chat / Q&A  -> text.pollinations.ai  (no key required)
   - Image gen   -> image.pollinations.ai (no key required)
   - Video gen   -> animated frame sequence (built-in, no key)
                    or real text-to-video via Replicate if a key is set
   ============================================================ */

(function () {
  "use strict";

  // ---------- State ----------
  const state = {
    mode: "chat",
    busy: false,
    history: [], // {id, mode, title, messages:[{role, content, type}]}
    current: null,
    settings: loadSettings(),
  };

  // ---------- Element refs ----------
  const $ = (id) => document.getElementById(id);
  const conversation = $("conversation");
  const welcome = $("welcome");
  const promptInput = $("promptInput");
  const sendBtn = $("sendBtn");
  const statusDot = $("statusDot");
  const modeTitle = $("modeTitle");
  const modeDesc = $("modeDesc");
  const suggestionsEl = $("suggestions");
  const historyList = $("historyList");
  const sidebar = $("sidebar");

  const MODE_META = {
    chat: {
      title: "Chat / Q&A",
      desc: "Ask anything — KingFuryAI will answer.",
      placeholder: "Message KingFuryAI...",
      suggestions: [
        ["Explain quantum computing", "in simple terms with an example"],
        ["Write a Python function", "to check if a number is prime"],
        ["Plan a 3-day trip", "to Tokyo on a budget"],
        ["Summarize", "the theory of relativity"],
      ],
    },
    image: {
      title: "Image Generation",
      desc: "Describe an image and KingFuryAI will create it.",
      placeholder: "Describe the image you want to generate...",
      suggestions: [
        ["A cyberpunk city", "at night, neon lights, rain"],
        ["A cute robot", "watering plants, pixar style"],
        ["Majestic lion", "in the savanna at golden hour"],
        ["Futuristic sports car", "concept, studio lighting"],
      ],
    },
    video: {
      title: "Video Generation",
      desc: "Describe a scene — KingFuryAI builds an animated video.",
      placeholder: "Describe the video scene you want...",
      suggestions: [
        ["Waves crashing", "on a tropical beach at sunset"],
        ["A spaceship", "flying through an asteroid field"],
        ["Northern lights", "over snowy mountains"],
        ["A blooming flower", "time-lapse, macro shot"],
      ],
    },
  };

  // ---------- Init ----------
  function init() {
    renderSuggestions();
    bindEvents();
    loadHistory();
    autoGrow();
  }

  function bindEvents() {
    sendBtn.addEventListener("click", handleSend);
    promptInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    });
    promptInput.addEventListener("input", autoGrow);

    document.querySelectorAll(".mode-item").forEach((btn) => {
      btn.addEventListener("click", () => setMode(btn.dataset.mode));
    });

    $("newChatBtn").addEventListener("click", newSession);
    $("menuToggle").addEventListener("click", () => sidebar.classList.toggle("open"));

    // settings modal
    $("settingsBtn").addEventListener("click", openSettings);
    $("closeSettings").addEventListener("click", closeSettings);
    $("saveSettings").addEventListener("click", saveSettingsFromModal);
    $("settingsModal").addEventListener("click", (e) => {
      if (e.target.id === "settingsModal") closeSettings();
    });
  }

  // ---------- Mode handling ----------
  function setMode(mode) {
    state.mode = mode;
    const meta = MODE_META[mode];
    modeTitle.innerHTML = meta.title;
    modeDesc.textContent = meta.desc;
    promptInput.placeholder = meta.placeholder;

    document.querySelectorAll(".mode-item").forEach((b) =>
      b.classList.toggle("active", b.dataset.mode === mode)
    );

    $("imageOptions").hidden = mode !== "image";
    $("videoOptions").hidden = mode !== "video";

    renderSuggestions();
    sidebar.classList.remove("open");
  }

  function renderSuggestions() {
    const meta = MODE_META[state.mode];
    suggestionsEl.innerHTML = "";
    meta.suggestions.forEach(([title, sub]) => {
      const el = document.createElement("button");
      el.className = "suggestion";
      el.innerHTML = `<strong>${escapeHtml(title)}</strong><span>${escapeHtml(sub)}</span>`;
      el.addEventListener("click", () => {
        promptInput.value = `${title} ${sub}`;
        autoGrow();
        handleSend();
      });
      suggestionsEl.appendChild(el);
    });
  }

  // ---------- Send ----------
  async function handleSend() {
    const text = promptInput.value.trim();
    if (!text || state.busy) return;

    ensureSession();
    hideWelcome();
    addMessage("user", text);
    promptInput.value = "";
    autoGrow();
    setBusy(true);

    try {
      if (state.mode === "chat") await runChat(text);
      else if (state.mode === "image") await runImage(text);
      else if (state.mode === "video") await runVideo(text);
    } catch (err) {
      console.error(err);
      updateOrAddBot(`⚠️ Something went wrong: ${err.message || err}. Please try again.`);
    } finally {
      setBusy(false);
      persistHistory();
    }
  }

  // ---------- Chat ----------
  async function runChat(text) {
    const bubble = addTypingBot();
    const model = state.settings.chatModel || "openai";

    // Build a short context from prior chat messages in this session
    const msgs = (state.current.messages || [])
      .filter((m) => m.type === "text")
      .slice(-10)
      .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.content }));

    const payload = {
      messages: [
        { role: "system", content: "You are KingFuryAI, a helpful, knowledgeable AI assistant. Answer clearly and concisely." },
        ...msgs,
      ],
      model,
    };

    try {
      const res = await fetch("https://text.pollinations.ai/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const answer = (await res.text()).trim();
      typeOut(bubble, answer || "I couldn't generate a response. Please try rephrasing.");
      finalizeBotText(bubble, answer);
    } catch (e) {
      // Fallback to GET endpoint
      try {
        const url = "https://text.pollinations.ai/" + encodeURIComponent(text) + "?model=" + encodeURIComponent(model);
        const res2 = await fetch(url);
        const answer2 = (await res2.text()).trim();
        typeOut(bubble, answer2);
        finalizeBotText(bubble, answer2);
      } catch (e2) {
        throw new Error("Chat service unreachable");
      }
    }
  }

  // ---------- Image ----------
  async function runImage(text) {
    const style = $("imageStyle").value;
    const size = $("imageSize").value.split("x");
    const w = size[0], h = size[1];
    const fullPrompt = style ? `${text}, ${style}` : text;
    const seed = Math.floor(Math.random() * 1e9);
    const url =
      "https://image.pollinations.ai/prompt/" +
      encodeURIComponent(fullPrompt) +
      `?width=${w}&height=${h}&seed=${seed}&nologo=true`;

    const { bubble, nameEl } = addBotShell();
    nameEl.textContent = "KingFuryAI · Image";
    bubble.innerHTML = `<div class="typing"><span></span><span></span><span></span></div> Painting your image...`;

    await loadImage(url);

    bubble.innerHTML = "";
    const img = document.createElement("img");
    img.className = "gen-image";
    img.src = url;
    img.alt = text;
    bubble.appendChild(img);

    const actions = document.createElement("div");
    actions.className = "media-actions";
    actions.innerHTML =
      `<a href="${url}" download="kingfuryai-image.png" target="_blank" rel="noopener">⬇ Download</a>` +
      `<a href="${url}" target="_blank" rel="noopener">↗ Open</a>`;
    const regen = document.createElement("button");
    regen.textContent = "↻ Regenerate";
    regen.addEventListener("click", () => { promptInput.value = text; handleSend(); });
    actions.appendChild(regen);
    bubble.appendChild(actions);

    recordBotMessage("[image] " + text, "image");
    scrollDown();
  }

  // ---------- Video ----------
  async function runVideo(text) {
    if (state.settings.videoApiKey) {
      try {
        await runVideoReplicate(text, state.settings.videoApiKey);
        return;
      } catch (e) {
        console.warn("Replicate video failed, falling back:", e);
      }
    }
    await runVideoFrames(text);
  }

  // Built-in: generate N images and animate them on a canvas (no key required)
  async function runVideoFrames(text) {
    const frameCount = parseInt($("videoFrames").value, 10) || 8;
    const speed = parseInt($("videoSpeed").value, 10) || 400;

    const { bubble, nameEl } = addBotShell();
    nameEl.textContent = "KingFuryAI · Video";
    bubble.innerHTML = `<div class="typing"><span></span><span></span><span></span></div> Generating <span class="fc">0</span>/${frameCount} frames...`;
    const counter = bubble.querySelector(".fc");

    const W = 640, H = 360;
    const frames = [];
    for (let i = 0; i < frameCount; i++) {
      const seed = 1000 + i * 7;
      const motion = videoMotionPhrase(text, i, frameCount);
      const url =
        "https://image.pollinations.ai/prompt/" +
        encodeURIComponent(motion) +
        `?width=${W}&height=${H}&seed=${seed}&nologo=true`;
      const img = await loadImage(url);
      frames.push(img);
      if (counter) counter.textContent = String(i + 1);
    }

    bubble.innerHTML = "";
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    canvas.className = "video-canvas";
    bubble.appendChild(canvas);
    const ctx = canvas.getContext("2d");

    let idx = 0, playing = true;
    function draw() {
      ctx.drawImage(frames[idx], 0, 0, W, H);
      // caption bar
      ctx.fillStyle = "rgba(0,0,0,0.45)";
      ctx.fillRect(0, H - 28, W, 28);
      ctx.fillStyle = "#fff";
      ctx.font = "14px Inter, sans-serif";
      ctx.fillText("KingFuryAI · " + text.slice(0, 60), 10, H - 9);
    }
    draw();
    let timer = setInterval(() => {
      if (!playing) return;
      idx = (idx + 1) % frames.length;
      draw();
    }, speed);

    const actions = document.createElement("div");
    actions.className = "media-actions";
    const playBtn = document.createElement("button");
    playBtn.textContent = "⏸ Pause";
    playBtn.addEventListener("click", () => {
      playing = !playing;
      playBtn.textContent = playing ? "⏸ Pause" : "▶ Play";
    });
    const dl = document.createElement("button");
    dl.textContent = "⬇ Download frames (GIF-style)";
    dl.addEventListener("click", () => downloadFrames(frames, text));
    actions.appendChild(playBtn);
    actions.appendChild(dl);
    bubble.appendChild(actions);

    const note = document.createElement("div");
    note.style.cssText = "font-size:11px;color:var(--text-dim);margin-top:8px";
    note.textContent = "Built-in animated video (frame sequence). Add a Replicate API key in Settings for true text-to-video.";
    bubble.appendChild(note);

    recordBotMessage("[video] " + text, "video");
    scrollDown();
  }

  function videoMotionPhrase(text, i, total) {
    const t = i / Math.max(1, total - 1);
    const cams = [
      "wide establishing shot",
      "slow camera push in",
      "medium shot, slight pan",
      "closer view, motion blur",
      "dynamic angle, depth of field",
      "cinematic close-up",
    ];
    const cam = cams[i % cams.length];
    const time = t < 0.5 ? "early moment" : "later moment";
    return `${text}, cinematic film still, ${cam}, ${time}, consistent style, high detail`;
  }

  function downloadFrames(frames, text) {
    // Download each frame as PNG (simple, dependency-free approach)
    frames.forEach((img, i) => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0);
      const a = document.createElement("a");
      a.href = c.toDataURL("image/png");
      a.download = `kingfuryai-frame-${String(i + 1).padStart(2, "0")}.png`;
      a.click();
    });
  }

  // Real text-to-video via Replicate (requires API key)
  async function runVideoReplicate(text, apiKey) {
    const { bubble, nameEl } = addBotShell();
    nameEl.textContent = "KingFuryAI · Video";
    bubble.innerHTML = `<div class="typing"><span></span><span></span><span></span></div> Rendering video via Replicate...`;

    // zeroscope / similar text-to-video model
    const start = await fetch("https://api.replicate.com/v1/predictions", {
      method: "POST",
      headers: {
        Authorization: "Token " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: "9f747673945c62801b13b84701c783929c0ee784e4748ec062204894dda1a351",
        input: { prompt: text },
      }),
    });
    if (!start.ok) throw new Error("Replicate start failed " + start.status);
    let pred = await start.json();

    while (pred.status !== "succeeded" && pred.status !== "failed") {
      await sleep(2500);
      const poll = await fetch(pred.urls.get, { headers: { Authorization: "Token " + apiKey } });
      pred = await poll.json();
    }
    if (pred.status === "failed") throw new Error("Replicate render failed");

    const videoUrl = Array.isArray(pred.output) ? pred.output[0] : pred.output;
    bubble.innerHTML = "";
    const video = document.createElement("video");
    video.src = videoUrl;
    video.controls = true;
    video.autoplay = true;
    video.loop = true;
    video.className = "video-canvas";
    bubble.appendChild(video);

    const actions = document.createElement("div");
    actions.className = "media-actions";
    actions.innerHTML = `<a href="${videoUrl}" target="_blank" rel="noopener">↗ Open</a>`;
    bubble.appendChild(actions);

    recordBotMessage("[video] " + text, "video");
    scrollDown();
  }

  // ---------- Message rendering ----------
  function addMessage(role, content, type = "text") {
    const { bubble, nameEl } = addShell(role);
    nameEl.textContent = role === "user" ? "You" : "KingFuryAI";
    bubble.textContent = content;
    recordMessage(role, content, type);
    scrollDown();
    return bubble;
  }

  function addShell(role) {
    const wrap = document.createElement("div");
    wrap.className = "msg " + role;
    const avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.textContent = role === "user" ? "🧑" : "👑";
    const col = document.createElement("div");
    col.style.flex = "1";
    const nameEl = document.createElement("div");
    nameEl.className = "name";
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    col.appendChild(nameEl);
    col.appendChild(bubble);
    wrap.appendChild(avatar);
    wrap.appendChild(col);
    conversation.appendChild(wrap);
    return { wrap, bubble, nameEl };
  }

  function addBotShell() {
    return addShell("bot");
  }

  function addTypingBot() {
    const { bubble, nameEl } = addBotShell();
    nameEl.textContent = "KingFuryAI";
    bubble.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>`;
    scrollDown();
    return bubble;
  }

  function typeOut(bubble, text) {
    bubble.textContent = "";
    let i = 0;
    const speed = text.length > 400 ? 4 : 12;
    clearInterval(bubble._typer);
    bubble._typer = setInterval(() => {
      bubble.textContent = text.slice(0, i);
      i += Math.max(1, Math.round(text.length / 120));
      scrollDown();
      if (i >= text.length) {
        bubble.textContent = text;
        clearInterval(bubble._typer);
      }
    }, speed);
  }

  function finalizeBotText(bubble, text) {
    recordBotMessage(text, "text");
  }

  function updateOrAddBot(text) {
    const bubble = addBotShell().bubble;
    bubble.textContent = text;
    scrollDown();
  }

  // ---------- Session / history ----------
  function ensureSession() {
    if (!state.current) {
      state.current = { id: Date.now(), mode: state.mode, title: "", messages: [] };
      state.history.unshift(state.current);
    }
  }

  function recordMessage(role, content, type) {
    if (!state.current) return;
    state.current.messages.push({ role, content, type });
    if (!state.current.title && role === "user") {
      state.current.title = content.slice(0, 40);
      renderHistory();
    }
  }
  function recordBotMessage(content, type) {
    recordMessage("bot", content, type);
  }

  function newSession() {
    state.current = null;
    conversation.innerHTML = "";
    conversation.appendChild(welcome);
    welcome.style.display = "";
    sidebar.classList.remove("open");
  }

  function renderHistory() {
    historyList.innerHTML = "";
    state.history.slice(0, 15).forEach((s) => {
      const li = document.createElement("li");
      const icon = s.mode === "image" ? "🖼️" : s.mode === "video" ? "🎬" : "💬";
      li.textContent = `${icon} ${s.title || "Untitled"}`;
      li.title = s.title;
      li.addEventListener("click", () => loadSession(s));
      historyList.appendChild(li);
    });
  }

  function loadSession(s) {
    state.current = s;
    setMode(s.mode);
    conversation.innerHTML = "";
    hideWelcome();
    s.messages.forEach((m) => {
      if (m.type === "text") {
        addMessageStatic(m.role, m.content);
      } else {
        addMessageStatic("bot", "↺ " + m.content + "  (re-run the prompt to regenerate media)");
      }
    });
    scrollDown();
    sidebar.classList.remove("open");
  }

  function addMessageStatic(role, content) {
    const { bubble, nameEl } = addShell(role);
    nameEl.textContent = role === "user" ? "You" : "KingFuryAI";
    bubble.textContent = content;
  }

  function persistHistory() {
    try {
      localStorage.setItem("kingfuryai_history", JSON.stringify(state.history.slice(0, 30)));
    } catch (e) {}
  }
  function loadHistory() {
    try {
      const raw = localStorage.getItem("kingfuryai_history");
      if (raw) {
        state.history = JSON.parse(raw);
        renderHistory();
      }
    } catch (e) {}
  }

  // ---------- Settings ----------
  function loadSettings() {
    try {
      return JSON.parse(localStorage.getItem("kingfuryai_settings")) || { chatModel: "openai", videoApiKey: "" };
    } catch (e) {
      return { chatModel: "openai", videoApiKey: "" };
    }
  }
  function openSettings() {
    $("videoApiKey").value = state.settings.videoApiKey || "";
    $("chatModel").value = state.settings.chatModel || "openai";
    $("settingsModal").hidden = false;
  }
  function closeSettings() { $("settingsModal").hidden = true; }
  function saveSettingsFromModal() {
    state.settings.videoApiKey = $("videoApiKey").value.trim();
    state.settings.chatModel = $("chatModel").value;
    localStorage.setItem("kingfuryai_settings", JSON.stringify(state.settings));
    closeSettings();
  }

  // ---------- Helpers ----------
  function setBusy(b) {
    state.busy = b;
    sendBtn.disabled = b;
    statusDot.classList.toggle("busy", b);
    statusDot.title = b ? "Working..." : "Ready";
  }
  function hideWelcome() { welcome.style.display = "none"; }
  function scrollDown() { conversation.scrollTop = conversation.scrollHeight; }
  function autoGrow() {
    promptInput.style.height = "auto";
    promptInput.style.height = Math.min(promptInput.scrollHeight, 180) + "px";
  }
  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load media"));
      img.src = url;
    });
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  document.addEventListener("DOMContentLoaded", init);
})();
