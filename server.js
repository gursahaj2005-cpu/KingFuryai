/* ============================================================
   KingFuryAI — Secure backend server
   ------------------------------------------------------------
   Responsibilities:
     - Serve the static frontend
     - Proxy AI requests (keeps API keys server-side)
     - Create & verify Razorpay payment orders (secret stays here)

   SECURITY: All secrets are read from environment variables.
             Never hardcode keys in source. See .env.example.
   ============================================================ */

"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

// ---- Minimal .env loader (no external dependency) ----------------------
(function loadEnv() {
  try {
    const envPath = path.join(__dirname, ".env");
    if (!fs.existsSync(envPath)) return;
    fs.readFileSync(envPath, "utf8").split("\n").forEach((line) => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
      if (m && !(m[1] in process.env)) {
        let v = m[2].trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
        process.env[m[1]] = v;
      }
    });
  } catch (e) { /* ignore */ }
})();

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

const PORT = process.env.PORT || 3000;

// ---- Env-driven config -------------------------------------------------
const CFG = {
  nvidiaKey: process.env.NVIDIA_API_KEY || "",
  openaiKey: process.env.OPENAI_API_KEY || "",
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || "",
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || "",
};

// ---- AI model catalogue (NVIDIA, OpenAI-compatible API) ----------------
// Friendly id -> { label, slug, tier }. Only allow-listed models are accepted.
const MODELS = {
  "llama-3.3-70b":   { label: "Llama 3.3 70B (Top)",        slug: "meta/llama-3.3-70b-instruct",            tier: "premium" },
  "llama-3.1-70b":   { label: "Llama 3.1 70B",              slug: "meta/llama-3.1-70b-instruct",            tier: "premium" },
  "nemotron-49b":    { label: "Nemotron Super 49B (NVIDIA)", slug: "nvidia/llama-3.3-nemotron-super-49b-v1", tier: "premium" },
  "llama-3.1-8b":    { label: "Llama 3.1 8B (Fast)",        slug: "meta/llama-3.1-8b-instruct",             tier: "standard" },
};
const STANDARD_MODEL = "llama-3.1-8b";
const PREMIUM_MODEL = "llama-3.3-70b";

// Plans (single source of truth, mirrored on the client for display only)
const PLANS = {
  monthly: { id: "monthly", label: "Pro Monthly", amount: 200, currency: "USD", credits: 10000 },   // $2.00
  yearly:  { id: "yearly",  label: "Pro Yearly",  amount: 1500, currency: "USD", credits: 100000 },  // $15.00
};

// ---- Public config endpoint (safe values only) -------------------------
app.get("/api/config", (req, res) => {
  const aiEnabled = Boolean(CFG.nvidiaKey || CFG.openaiKey);
  res.json({
    razorpayKeyId: CFG.razorpayKeyId,            // public key id is safe to expose
    paymentsEnabled: Boolean(CFG.razorpayKeyId && CFG.razorpayKeySecret),
    premiumModels: aiEnabled,
    aiProvider: CFG.nvidiaKey ? "nvidia" : (CFG.openaiKey ? "openai" : "free"),
    models: Object.entries(MODELS).map(([id, m]) => ({ id, label: m.label, tier: m.tier })),
    defaultModel: PREMIUM_MODEL,
    plans: PLANS,
  });
});

// ---- AI: Chat proxy ----------------------------------------------------
// Priority: NVIDIA (if key set) -> OpenAI (if key set) -> free Pollinations.
// Keeps every API key server-side. Never exposed to the browser.
app.post("/api/chat", async (req, res) => {
  try {
    const { messages = [], model, premium = false } = req.body || {};

    // ---- NVIDIA (top models) ----
    if (CFG.nvidiaKey) {
      // Resolve requested model id against the allow-list; fall back by tier.
      let chosen = MODELS[model] ? model : (premium ? PREMIUM_MODEL : STANDARD_MODEL);
      const slug = MODELS[chosen].slug;
      const r = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + CFG.nvidiaKey },
        body: JSON.stringify({ model: slug, messages, temperature: 0.7, max_tokens: 1024 }),
      });
      if (!r.ok) {
        const errTxt = await r.text();
        throw new Error("NVIDIA HTTP " + r.status + ": " + errTxt.slice(0, 160));
      }
      const data = await r.json();
      return res.json({ text: (data.choices?.[0]?.message?.content || "").trim(), model: chosen, provider: "nvidia" });
    }

    // ---- OpenAI ----
    if (CFG.openaiKey) {
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + CFG.openaiKey },
        body: JSON.stringify({ model: "gpt-4o-mini", messages, temperature: 0.7 }),
      });
      if (!r.ok) throw new Error("OpenAI HTTP " + r.status);
      const data = await r.json();
      return res.json({ text: data.choices?.[0]?.message?.content?.trim() || "", provider: "openai" });
    }

    // ---- Free fallback (no key required) ----
    const r = await fetch("https://text.pollinations.ai/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, model: "openai" }),
    });
    if (!r.ok) throw new Error("Pollinations HTTP " + r.status);
    const text = (await r.text()).trim();
    return res.json({ text, provider: "free" });
  } catch (err) {
    console.error("chat error:", err.message);
    res.status(502).json({ error: "Chat service error", detail: err.message });
  }
});

// ---- AI: Image (returns a generation URL) ------------------------------
const IMAGE_MODELS = ["flux", "flux-realism", "flux-anime", "flux-3d", "turbo"];
app.post("/api/image", (req, res) => {
  const { prompt = "", width = 1024, height = 1024, model = "flux" } = req.body || {};
  if (!prompt.trim()) return res.status(400).json({ error: "Prompt required" });
  const w = Math.min(parseInt(width, 10) || 1024, 1920);
  const h = Math.min(parseInt(height, 10) || 1024, 1920);
  const m = IMAGE_MODELS.includes(model) ? model : "flux";
  const seed = Math.floor(Math.random() * 1e9);
  const url =
    "https://image.pollinations.ai/prompt/" +
    encodeURIComponent(prompt) +
    `?width=${w}&height=${h}&seed=${seed}&model=${encodeURIComponent(m)}&nologo=true`;
  res.json({ url });
});

// ---- Razorpay: create order -------------------------------------------
app.post("/api/razorpay/order", async (req, res) => {
  try {
    const { plan } = req.body || {};
    const p = PLANS[plan];
    if (!p) return res.status(400).json({ error: "Unknown plan" });
    if (!CFG.razorpayKeyId || !CFG.razorpayKeySecret) {
      return res.status(503).json({ error: "Payments not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET." });
    }

    const auth = Buffer.from(`${CFG.razorpayKeyId}:${CFG.razorpayKeySecret}`).toString("base64");
    const r = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Basic " + auth },
      body: JSON.stringify({
        amount: p.amount,          // smallest currency unit
        currency: p.currency,
        receipt: "kf_" + Date.now(),
        notes: { plan: p.id, credits: String(p.credits) },
      }),
    });
    const order = await r.json();
    if (!r.ok) throw new Error(order.error?.description || "Order create failed");
    res.json({ order, plan: p, keyId: CFG.razorpayKeyId });
  } catch (err) {
    console.error("order error:", err.message);
    res.status(502).json({ error: "Could not create order", detail: err.message });
  }
});

// ---- Razorpay: verify payment signature --------------------------------
app.post("/api/razorpay/verify", (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, plan } = req.body || {};
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: "Missing payment fields" });
    }
    const expected = crypto
      .createHmac("sha256", CFG.razorpayKeySecret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest("hex");

    const valid = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(razorpay_signature));
    if (!valid) return res.status(400).json({ verified: false, error: "Signature mismatch" });

    const p = PLANS[plan];
    res.json({ verified: true, creditsGranted: p ? p.credits : 0, plan: p ? p.id : null });
  } catch (err) {
    console.error("verify error:", err.message);
    res.status(400).json({ verified: false, error: err.message });
  }
});

app.get("/healthz", (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  const provider = CFG.nvidiaKey ? "NVIDIA (top models)" : (CFG.openaiKey ? "OpenAI" : "free fallback only");
  console.log(`KingFuryAI server running on http://localhost:${PORT}`);
  console.log(`  payments: ${CFG.razorpayKeyId ? "configured" : "NOT configured"}`);
  console.log(`  AI provider: ${provider}`);
});
