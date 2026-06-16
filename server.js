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

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname)));

const PORT = process.env.PORT || 3000;

// ---- Env-driven config -------------------------------------------------
const CFG = {
  openaiKey: process.env.OPENAI_API_KEY || "",
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || "",
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || "",
};

// Plans (single source of truth, mirrored on the client for display only)
const PLANS = {
  monthly: { id: "monthly", label: "Pro Monthly", amount: 200, currency: "USD", credits: 10000 },   // $2.00
  yearly:  { id: "yearly",  label: "Pro Yearly",  amount: 1500, currency: "USD", credits: 100000 },  // $15.00
};

// ---- Public config endpoint (safe values only) -------------------------
app.get("/api/config", (req, res) => {
  res.json({
    razorpayKeyId: CFG.razorpayKeyId,            // public key id is safe to expose
    paymentsEnabled: Boolean(CFG.razorpayKeyId && CFG.razorpayKeySecret),
    premiumModels: Boolean(CFG.openaiKey),
    plans: PLANS,
  });
});

// ---- AI: Chat proxy ----------------------------------------------------
// Uses OpenAI if a key is configured, otherwise falls back to the free
// keyless Pollinations text endpoint so the site always works.
app.post("/api/chat", async (req, res) => {
  try {
    const { messages = [], model = "openai", premium = false } = req.body || {};

    if (premium && CFG.openaiKey) {
      const r = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + CFG.openaiKey,
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages,
          temperature: 0.7,
        }),
      });
      if (!r.ok) throw new Error("OpenAI HTTP " + r.status);
      const data = await r.json();
      return res.json({ text: data.choices?.[0]?.message?.content?.trim() || "" });
    }

    // Free fallback (no key required)
    const r = await fetch("https://text.pollinations.ai/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages, model: "openai" }),
    });
    if (!r.ok) throw new Error("Pollinations HTTP " + r.status);
    const text = (await r.text()).trim();
    return res.json({ text });
  } catch (err) {
    console.error("chat error:", err.message);
    res.status(502).json({ error: "Chat service error", detail: err.message });
  }
});

// ---- AI: Image (returns a generation URL) ------------------------------
app.post("/api/image", (req, res) => {
  const { prompt = "", width = 1024, height = 1024 } = req.body || {};
  if (!prompt.trim()) return res.status(400).json({ error: "Prompt required" });
  const seed = Math.floor(Math.random() * 1e9);
  const url =
    "https://image.pollinations.ai/prompt/" +
    encodeURIComponent(prompt) +
    `?width=${width}&height=${height}&seed=${seed}&nologo=true`;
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
  console.log(`KingFuryAI server running on http://localhost:${PORT}`);
  console.log(`  payments: ${CFG.razorpayKeyId ? "configured" : "NOT configured"}`);
  console.log(`  premium models: ${CFG.openaiKey ? "configured" : "free fallback only"}`);
});
