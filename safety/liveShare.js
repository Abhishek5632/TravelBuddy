// safety/liveShare.js
//
// Live location sharing + SOS + "check-in or I alert my contacts" for trips,
// built for places with weak signal (hills, camping).
//
//  - Owner (logged in) starts a share -> gets an unguessable link.
//  - Anyone with the link sees the latest location, trail, battery, SOS state.
//  - SOS emails contacts (if Resend is configured) and flags the share.
//  - Check-in timer: if the owner is not back by the due time (+grace),
//    contacts are emailed automatically with the last known location.
//
// Honest limits: location is only sent while the owner's page is open
// (web pages are paused in the background by phones), and email needs
// RESEND_API_KEY / RESEND_FROM. SMS / WhatsApp / 112 are one-tap fallbacks
// in the UI because they work when mobile data does not.

import express from "express";
import crypto from "crypto";
import { ObjectId } from "mongodb";
import rateLimit from "express-rate-limit";

const TOKEN_RE = /^[a-f0-9]{32}$/;
const EMAIL_RE = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/;
const TRAIL_MAX = 300;
const STALE_MS = 5 * 60 * 1000;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------------------------------------------------------------
// helpers
// ---------------------------------------------------------------

function validPoint(body) {
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const acc = Number(body.accuracy);
  const bat = Number(body.battery);
  return {
    lat, lng,
    acc: Number.isFinite(acc) && acc >= 0 ? Math.round(acc) : null,
    battery: Number.isFinite(bat) && bat >= 0 && bat <= 100 ? Math.round(bat) : null
  };
}

function cleanContacts(list) {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    const v = String(e || "").trim().toLowerCase().slice(0, 120);
    if (EMAIL_RE.test(v) && !out.includes(v)) out.push(v);
    if (out.length === 3) break;
  }
  return out;
}

function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, "");
  const proto = req.get("x-forwarded-proto")?.split(",")[0] || req.protocol;
  return `${proto}://${req.get("host")}`;
}

const mapsLink = (p) => `https://www.google.com/maps?q=${p.lat},${p.lng}`;

function haversineM(a, b) {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Resend (same service the app already uses for OTP emails)
async function sendEmail(to, subject, html) {
  const key = process.env.RESEND_API_KEY, from = process.env.RESEND_FROM;
  if (!key || !from || !to.length) return 0;
  let sent = 0;
  for (const addr of to) {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ from, to: [addr], subject, html }),
        signal: AbortSignal.timeout(10000)
      });
      if (r.ok) sent++; else console.error("⚠️ safety email failed:", r.status);
    } catch (e) { console.error("⚠️ safety email error:", e.message); }
  }
  return sent;
}

function emailShell(title, color, bodyHtml) {
  return `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto">
    <h2 style="color:${color}">${title}</h2>${bodyHtml}
    <p style="color:#888;font-size:12px">Sent by TravelBuddy safety. If you don't know this person, ignore this email.</p></div>`;
}

// ---------------------------------------------------------------
// router
// ---------------------------------------------------------------

export function createSafetyRouter({ getCollections, authenticateToken }) {
  const router = express.Router();
  const col = () => getCollections();

  const perUser = (max, windowMs) => rateLimit({
    windowMs, max, standardHeaders: true, legacyHeaders: false,
    keyGenerator: (req) => String(req.user?.userId || req.ip),
    message: { success: false, message: "Too many requests. Please slow down." }
  });
  const updateLimiter = perUser(40, 60 * 1000);
  const sosLimiter = perUser(10, 60 * 60 * 1000);
  const startLimiter = perUser(20, 60 * 60 * 1000);
  const trackLimiter = rateLimit({
    windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
    message: { success: false, message: "Too many requests." }
  });

  const activeShare = (userId) => col().liveShares.findOne({
    userId, active: true, expiresAt: { $gt: new Date() }
  });

  async function createShare(req, { hours, label, contacts, checkinMinutes }) {
    const now = new Date();
    const hrs = Math.min(Math.max(Math.floor(Number(hours)) || 12, 1), 48);
    const expiresAt = new Date(now.getTime() + hrs * 3600 * 1000);

    await col().liveShares.updateMany(               // one active share per user
      { userId: req.user.userId, active: true },
      { $set: { active: false, endedAt: now } }
    );

    const user = await col().users.findOne(
      { _id: new ObjectId(req.user.userId) },
      { projection: { firstName: 1 } }
    );

    const share = {
      token: crypto.randomBytes(16).toString("hex"),
      userId: req.user.userId,
      name: String(user?.firstName || "Your friend").slice(0, 40),
      label: String(label || "").trim().slice(0, 80),
      contacts: cleanContacts(contacts),
      active: true,
      createdAt: now,
      expiresAt,
      purgeAt: new Date(expiresAt.getTime() + 24 * 3600 * 1000),
      last: null,
      trail: [],
      sos: { active: false },
      checkin: null
    };

    const m = Math.floor(Number(checkinMinutes));
    if (m >= 15 && m <= 48 * 60) {
      share.checkin = { dueAt: new Date(now.getTime() + m * 60000), graceMin: 15, alertedAt: null };
    }

    await col().liveShares.insertOne(share);
    return share;
  }

  const trackUrl = (req, share) => `${baseUrl(req)}/track.html?t=${share.token}`;

  const ownerView = (req, s) => s && ({
    token: s.token,
    url: trackUrl(req, s),
    label: s.label,
    contacts: s.contacts,
    expiresAt: s.expiresAt,
    last: s.last,
    sos: s.sos,
    checkin: s.checkin
  });

  // ----- owner: start ------------------------------------------------
  router.post("/live-share/start", authenticateToken, startLimiter, async (req, res) => {
    try {
      const share = await createShare(req, req.body || {});
      const url = trackUrl(req, share);

      const emailed = await sendEmail(
        share.contacts,
        `${share.name} is sharing their live location with you`,
        emailShell("Live location shared 📍", "#00897b", `
          <p><b>${esc(share.name)}</b> started sharing their live location${share.label ? ` for <b>${esc(share.label)}</b>` : ""}.</p>
          <p><a href="${url}" style="background:#00BFA6;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Open live map</a></p>
          <p>The link stops working at ${esc(share.expiresAt.toUTCString())}${share.checkin ? `, and you will be emailed automatically if ${esc(share.name)} doesn't check in on time` : ""}.</p>`)
      );

      res.json({ success: true, emailed, share: ownerView(req, share) });
    } catch (e) {
      console.error("❌ live-share/start:", e);
      res.status(500).json({ success: false, message: "Could not start sharing." });
    }
  });

  // ----- owner: current share (resume after reload) -------------------
  router.get("/live-share/me", authenticateToken, async (req, res) => {
    try {
      res.json({ success: true, share: ownerView(req, await activeShare(req.user.userId)) || null });
    } catch (e) {
      res.status(500).json({ success: false, message: "Server error" });
    }
  });

  // ----- owner: location update -------------------------------------
  router.post("/live-share/update", authenticateToken, updateLimiter, async (req, res) => {
    try {
      const p = validPoint(req.body || {});
      if (!p) return res.status(400).json({ success: false, message: "Valid location required." });

      const share = await activeShare(req.user.userId);
      if (!share) return res.status(404).json({ success: false, message: "No active share." });

      const now = new Date();
      const last = { lat: p.lat, lng: p.lng, acc: p.acc, battery: p.battery, at: now };
      const prev = share.trail[share.trail.length - 1];
      const moved = !prev || haversineM(prev, p) > 20 || now - new Date(prev.at) > 2 * 60 * 1000;

      const update = { $set: { last } };
      if (moved) update.$push = { trail: { $each: [{ lat: p.lat, lng: p.lng, at: now }], $slice: -TRAIL_MAX } };
      await col().liveShares.updateOne({ _id: share._id }, update);

      res.json({ success: true, sos: share.sos?.active || false });
    } catch (e) {
      console.error("❌ live-share/update:", e);
      res.status(500).json({ success: false, message: "Could not update." });
    }
  });

  // ----- owner: SOS ---------------------------------------------------
  router.post("/live-share/sos", authenticateToken, sosLimiter, async (req, res) => {
    try {
      const p = validPoint(req.body || {});
      if (!p) return res.status(400).json({ success: false, message: "Valid location required for SOS." });

      let share = await activeShare(req.user.userId);
      if (!share) share = await createShare(req, { hours: 12, label: "SOS", contacts: req.body.contacts });

      const now = new Date();
      const note = String(req.body.note || "").trim().slice(0, 200) || share.sos?.note || "";   // a repeat press keeps the first note

      // only email contacts once every 2 minutes, but always record latest position
      const shouldNotify = !share.sos?.notifiedAt || now - new Date(share.sos.notifiedAt) > 2 * 60 * 1000;

      await col().liveShares.updateOne({ _id: share._id }, {
        $set: {
          last: { lat: p.lat, lng: p.lng, acc: p.acc, battery: p.battery, at: now },
          sos: { active: true, at: share.sos?.active ? share.sos.at : now, lat: p.lat, lng: p.lng, note,
                 notifiedAt: shouldNotify ? now : share.sos?.notifiedAt || null }
        }
      });

      await col().reports.insertOne({            // keep the existing audit trail
        type: "sos", userId: req.user.userId, email: req.user.email,
        latitude: p.lat, longitude: p.lng, tripId: share._id.toString(),
        status: "open", createdAt: now
      });

      let emailed = 0;
      if (shouldNotify) {
        emailed = await sendEmail(
          share.contacts,
          `🚨 SOS from ${share.name}`,
          emailShell("🚨 SOS alert", "#d32f2f", `
            <p><b>${esc(share.name)}</b> pressed the SOS button${note ? `: “${esc(note)}”` : ""}.</p>
            <p>Last known location: <a href="${mapsLink(p)}">${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</a>${p.acc ? ` (±${p.acc} m)` : ""}${p.battery != null ? `, battery ${p.battery}%` : ""}.</p>
            <p><a href="${trackUrl(req, share)}" style="background:#d32f2f;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Open live map</a></p>
            <p><b>Try calling them now. If you can't reach them, call 112 (India) and share this location.</b></p>`)
        );
      }

      res.json({ success: true, emailed, contacts: share.contacts.length, url: trackUrl(req, share) });
    } catch (e) {
      console.error("❌ live-share/sos:", e);
      res.status(500).json({ success: false, message: "Could not send SOS." });
    }
  });

  router.post("/live-share/sos/cancel", authenticateToken, async (req, res) => {
    try {
      const share = await activeShare(req.user.userId);
      if (!share || !share.sos?.active) return res.json({ success: true });
      await col().liveShares.updateOne({ _id: share._id }, { $set: { sos: { active: false, resolvedAt: new Date() } } });
      const emailed = await sendEmail(
        share.contacts, `✅ ${share.name} marked themselves safe`,
        emailShell("Marked safe ✅", "#2e7d32", `<p><b>${esc(share.name)}</b> cancelled the SOS and says they are safe.</p>`)
      );
      res.json({ success: true, emailed });
    } catch (e) {
      res.status(500).json({ success: false, message: "Server error" });
    }
  });

  // ----- owner: check-in timer ---------------------------------------
  router.post("/live-share/checkin", authenticateToken, async (req, res) => {
    try {
      const share = await activeShare(req.user.userId);
      if (!share) return res.status(404).json({ success: false, message: "Start sharing first." });
      const m = Math.floor(Number(req.body.minutes));
      if (!(m >= 15 && m <= 48 * 60)) {
        return res.status(400).json({ success: false, message: "Choose between 15 minutes and 48 hours." });
      }
      const checkin = { dueAt: new Date(Date.now() + m * 60000), graceMin: 15, alertedAt: null };
      await col().liveShares.updateOne({ _id: share._id }, { $set: { checkin } });
      res.json({ success: true, checkin });
    } catch (e) {
      res.status(500).json({ success: false, message: "Server error" });
    }
  });

  router.post("/live-share/checkin/done", authenticateToken, async (req, res) => {
    try {
      const share = await activeShare(req.user.userId);
      if (share) {
        await col().liveShares.updateOne({ _id: share._id }, { $set: { checkin: null } });
        if (share.checkin?.alertedAt) {
          await sendEmail(share.contacts, `✅ ${share.name} checked in`,
            emailShell("Checked in ✅", "#2e7d32", `<p><b>${esc(share.name)}</b> is back and has checked in safely.</p>`));
        }
      }
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ success: false, message: "Server error" });
    }
  });

  // ----- owner: stop (also deletes the trail) ---------------------------
  router.post("/live-share/stop", authenticateToken, async (req, res) => {
    try {
      await col().liveShares.updateMany(
        { userId: req.user.userId, active: true },
        { $set: { active: false, endedAt: new Date(), trail: [], last: null, checkin: null } }
      );
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ success: false, message: "Server error" });
    }
  });

  // ----- PUBLIC: what a contact sees -------------------------------------
  router.get("/track/:token", trackLimiter, async (req, res) => {
    try {
      res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
      if (!TOKEN_RE.test(req.params.token)) return res.status(404).json({ success: false });

      const s = await col().liveShares.findOne({ token: req.params.token });
      if (!s) return res.status(404).json({ success: false, message: "Link not found." });

      const now = Date.now();
      const live = s.active && new Date(s.expiresAt) > now;
      if (!live) return res.json({ success: true, ended: true, name: s.name });

      const lastAt = s.last ? new Date(s.last.at).getTime() : null;
      const dueMs = s.checkin ? new Date(s.checkin.dueAt).getTime() + s.checkin.graceMin * 60000 : null;

      // deliberately NO email / phone / userId in the public payload
      res.json({
        success: true,
        ended: false,
        name: s.name,
        label: s.label,
        last: s.last,
        stale: lastAt ? now - lastAt > STALE_MS : true,
        trail: (s.trail || []).slice(-150).map((t) => [t.lat, t.lng]),
        sos: s.sos?.active ? { at: s.sos.at, lat: s.sos.lat, lng: s.sos.lng, note: s.sos.note || "" } : null,
        checkin: s.checkin ? { dueAt: s.checkin.dueAt, overdue: now > dueMs } : null,
        expiresAt: s.expiresAt
      });
    } catch (e) {
      console.error("❌ track:", e.message);
      res.status(500).json({ success: false, message: "Server error" });
    }
  });

  return router;
}

// ---------------------------------------------------------------
// Background worker: missed check-ins -> email contacts
// ---------------------------------------------------------------

export function startCheckinWorker({ getCollections, publicUrl = () => process.env.PUBLIC_URL || "" }) {
  const tick = async () => {
    try {
      const { liveShares } = getCollections();
      if (!liveShares) return;                      // DB not connected yet
      const now = new Date();

      for (;;) {
        // atomically claim one overdue share so it is alerted exactly once
        const s = await liveShares.findOneAndUpdate(
          {
            active: true,
            expiresAt: { $gt: now },
            "checkin.alertedAt": null,
            "checkin.dueAt": { $lte: new Date(now.getTime() - 15 * 60000) }
          },
          { $set: { "checkin.alertedAt": now } },
          { returnDocument: "after" }
        );
        const share = s?.value !== undefined ? s.value : s;   // driver v5/v6 compatibility
        if (!share) break;

        const where = share.last
          ? `Last known location: <a href="${mapsLink(share.last)}">${share.last.lat.toFixed(5)}, ${share.last.lng.toFixed(5)}</a> (${new Date(share.last.at).toUTCString()}).`
          : "No location was received yet.";
        const link = publicUrl() ? `${publicUrl().replace(/\/$/, "")}/track.html?t=${share.token}` : "";

        await sendEmail(
          share.contacts,
          `⚠️ ${share.name} has not checked in`,
          emailShell("⚠️ Missed check-in", "#ef6c00", `
            <p><b>${esc(share.name)}</b> was due to check in by ${esc(new Date(share.checkin.dueAt).toUTCString())} and hasn't.</p>
            <p>${where}</p>${link ? `<p><a href="${link}">Open live map</a></p>` : ""}
            <p>Please try calling them. In hills or camps they may simply have no signal — if you can't reach them for a long time, call 112.</p>`)
        );
        console.log("⚠️ Missed check-in alert sent for share", share._id.toString());
      }
    } catch (e) {
      console.error("❌ check-in worker:", e.message);
    }
  };
  const timer = setInterval(tick, 60 * 1000);
  timer.unref?.();
  return tick;
}
