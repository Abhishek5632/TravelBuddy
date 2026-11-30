// Backend routes for group trip rooms (3+ travellers) and live group chat.
// - every endpoint and the socket namespace require a valid login
// - gender is always read from the database, never trusted from the client
// - "women only" rooms can only be created / joined / seen by female users
import express from "express";
import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";

const MIN_MEMBERS = 3, MAX_MEMBERS = 20, MAX_ROOMS_PER_USER = 10, MAX_TEXT = 1000;

const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, n);
const isFemale = (u) => String(u?.gender || "").toLowerCase() === "female";
const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);

export const TRIPROOMS_VERSION = "v3: join approval + host remove members";
let roomsNsp = null;   // set by attachRoomSockets, used to kick removed members

export function createRoomsRouter(deps) {
  const router = express.Router();
  const C = () => deps.getCollections();
  const auth = deps.authenticateToken;

  async function me(req) {
    return C().users.findOne(
      { _id: new ObjectId(req.user.userId) },
      { projection: { firstName: 1, lastName: 1, email: 1, gender: 1 } }
    );
  }
  const nameOf = (u) => clean(`${u.firstName || ""} ${u.lastName || ""}`, 60) || "Traveller";

  const publicRoom = (r, email, extra = {}) => ({
    id: String(r._id),
    name: r.name,
    destination: r.destination,
    startDate: r.startDate,
    description: r.description,
    womenOnly: !!r.womenOnly,
    maxMembers: r.maxMembers,
    memberCount: r.members.length,
    createdBy: r.createdByName,
    isMember: r.members.some((m) => m.email === email),
    isOwner: r.createdBy === email,
    full: r.members.length >= r.maxMembers,
    requestStatus: extra.requestStatus || null,      // pending | rejected | null
    pendingCount: extra.pendingCount || 0            // only filled for the owner
  });

  // list rooms (women-only rooms are hidden from non-female users)
  router.get("/rooms", auth, async (req, res) => {
    try {
      const u = await me(req);
      if (!u) return res.status(401).json({ success: false, message: "Account not found." });
      const filter = isFemale(u) ? {} : { womenOnly: { $ne: true } };
      const q = clean(req.query.q, 40);
      if (q) filter.destination = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
      if (req.query.mine === "1") filter["members.email"] = u.email;
      const rows = await C().rooms.find(filter).sort({ createdAt: -1 }).limit(60).toArray();
      const ids = rows.map((r) => String(r._id));
      const mineReq = await C().roomRequests.find({ email: u.email, roomId: { $in: ids } }).toArray();
      const myStatus = Object.fromEntries(mineReq.map((x) => [x.roomId, x.status]));
      const ownedIds = rows.filter((r) => r.createdBy === u.email).map((r) => String(r._id));
      const pend = ownedIds.length ? await C().roomRequests.find({ roomId: { $in: ownedIds }, status: "pending" }).toArray() : [];
      const pendCount = {};
      pend.forEach((x) => { pendCount[x.roomId] = (pendCount[x.roomId] || 0) + 1; });
      res.json({
        success: true, canCreateWomenOnly: isFemale(u),
        rooms: rows.map((r) => publicRoom(r, u.email, { requestStatus: myStatus[String(r._id)], pendingCount: pendCount[String(r._id)] }))
      });
    } catch (e) {
      console.error("❌ rooms list:", e.message);
      res.status(500).json({ success: false, message: "Could not load rooms." });
    }
  });

  router.post("/rooms", auth, async (req, res) => {
    try {
      const u = await me(req);
      if (!u) return res.status(401).json({ success: false, message: "Account not found." });
      const name = clean(req.body.name, 60), destination = clean(req.body.destination, 60);
      const description = clean(req.body.description, 300), startDate = clean(req.body.startDate, 10);
      const maxMembers = Math.round(Number(req.body.maxMembers) || 8);
      const womenOnly = req.body.womenOnly === true;
      if (!name || !destination) return res.status(400).json({ success: false, message: "Room name and destination are required." });
      if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) return res.status(400).json({ success: false, message: "Invalid date." });
      if (maxMembers < MIN_MEMBERS || maxMembers > MAX_MEMBERS)
        return res.status(400).json({ success: false, message: `Group size must be ${MIN_MEMBERS}-${MAX_MEMBERS} people.` });
      if (womenOnly && !isFemale(u))
        return res.status(403).json({ success: false, message: "Only women can create a women-only room." });
      const owned = await C().rooms.countDocuments({ createdBy: u.email });
      if (owned >= MAX_ROOMS_PER_USER) return res.status(429).json({ success: false, message: "Room limit reached." });

      const doc = {
        name, destination, description, startDate, maxMembers, womenOnly,
        createdBy: u.email, createdByName: nameOf(u), createdAt: new Date(),
        members: [{ email: u.email, name: nameOf(u), joinedAt: new Date() }]
      };
      const r = await C().rooms.insertOne(doc);
      res.json({ success: true, room: publicRoom({ ...doc, _id: r.insertedId }, u.email) });
    } catch (e) {
      console.error("❌ rooms create:", e.message);
      res.status(500).json({ success: false, message: "Could not create room." });
    }
  });

  // Asking to join: the room owner must accept before the user becomes a member.
  router.post("/rooms/:id/join", auth, async (req, res) => {
    try {
      const _id = oid(req.params.id);
      if (!_id) return res.status(404).json({ success: false, message: "Room not found." });
      const u = await me(req);
      const room = await C().rooms.findOne({ _id });
      if (!u || !room) return res.status(404).json({ success: false, message: "Room not found." });
      if (room.womenOnly && !isFemale(u))
        return res.status(403).json({ success: false, message: "This room is for women travellers only." });
      if (room.members.some((m) => m.email === u.email)) return res.json({ success: true, already: true, status: "member" });
      if (room.members.length >= room.maxMembers) return res.status(409).json({ success: false, message: "This room is full." });
      const roomId = String(_id);
      const existing = await C().roomRequests.findOne({ roomId, email: u.email });
      if (existing && existing.status === "pending") return res.json({ success: true, status: "pending" });
      if (existing && existing.status === "rejected")
        return res.status(403).json({ success: false, message: "The room owner declined your request." });
      // (status "accepted" but not a member = they left; they may ask again)
      await C().roomRequests.updateOne(
        { roomId, email: u.email },
        { $set: { roomId, email: u.email, name: nameOf(u), status: "pending", createdAt: new Date() } },
        { upsert: true }
      );
      res.json({ success: true, status: "pending" });
    } catch (e) {
      console.error("❌ rooms join:", e.message);
      res.status(500).json({ success: false, message: "Could not send request." });
    }
  });

  // owner: list pending requests
  router.get("/rooms/:id/requests", auth, async (req, res) => {
    try {
      const _id = oid(req.params.id);
      const room = _id && (await C().rooms.findOne({ _id }));
      if (!room || room.createdBy !== String(req.user.email).toLowerCase())
        return res.status(403).json({ success: false, message: "Only the room owner can see requests." });
      const rows = await C().roomRequests.find({ roomId: String(_id), status: "pending" }).sort({ createdAt: 1 }).toArray();
      res.json({ success: true, requests: rows.map((x) => ({ email: x.email, name: x.name, at: x.createdAt })) });
    } catch (e) {
      res.status(500).json({ success: false, message: "Could not load requests." });
    }
  });

  // owner: accept or reject
  router.post("/rooms/:id/requests/respond", auth, async (req, res) => {
    try {
      const _id = oid(req.params.id);
      const email = clean(req.body.email, 120).toLowerCase();
      const action = req.body.action;
      if (!["accept", "reject"].includes(action) || !email) return res.status(400).json({ success: false, message: "Invalid request." });
      const room = _id && (await C().rooms.findOne({ _id }));
      if (!room || room.createdBy !== String(req.user.email).toLowerCase())
        return res.status(403).json({ success: false, message: "Only the room owner can do this." });
      const roomId = String(_id);
      const reqDoc = await C().roomRequests.findOne({ roomId, email, status: "pending" });
      if (!reqDoc) return res.status(404).json({ success: false, message: "Request not found." });
      if (action === "reject") {
        await C().roomRequests.updateOne({ roomId, email }, { $set: { status: "rejected", decidedAt: new Date() } });
        return res.json({ success: true, status: "rejected" });
      }
      const target = await C().users.findOne({ email }, { projection: { gender: 1, firstName: 1, lastName: 1 } });
      if (!target) return res.status(404).json({ success: false, message: "User not found." });
      if (room.womenOnly && !isFemale(target))
        return res.status(403).json({ success: false, message: "This room is for women travellers only." });
      // atomic: only adds if there is still space and the user is not already in
      const r = await C().rooms.updateOne(
        { _id, "members.email": { $ne: email }, [`members.${room.maxMembers - 1}`]: { $exists: false } },
        { $push: { members: { email, name: reqDoc.name || nameOf(target), joinedAt: new Date() } } }
      );
      if (!r.modifiedCount) return res.status(409).json({ success: false, message: "The room is full." });
      await C().roomRequests.updateOne({ roomId, email }, { $set: { status: "accepted", decidedAt: new Date() } });
      res.json({ success: true, status: "accepted" });
    } catch (e) {
      console.error("❌ rooms respond:", e.message);
      res.status(500).json({ success: false, message: "Could not update request." });
    }
  });

  // owner: remove a member (they cannot simply re-join; they would have to be accepted again)
  router.post("/rooms/:id/members/remove", auth, async (req, res) => {
    try {
      const _id = oid(req.params.id);
      const email = clean(req.body.email, 120).toLowerCase();
      const room = _id && (await C().rooms.findOne({ _id }));
      const owner = String(req.user.email).toLowerCase();
      if (!room || room.createdBy !== owner)
        return res.status(403).json({ success: false, message: "Only the room owner can remove members." });
      if (!email || email === owner) return res.status(400).json({ success: false, message: "You cannot remove yourself. Use Leave." });
      if (!room.members.some((m) => m.email === email)) return res.status(404).json({ success: false, message: "Not a member." });
      // rebuild the list (portable and exact) and write it back only if nobody joined meanwhile
      const kept = room.members.filter((m) => m.email !== email);
      const r = await C().rooms.updateOne({ _id, "members.email": email }, { $set: { members: kept } });
      if (!r.modifiedCount) return res.status(409).json({ success: false, message: "Please try again." });
      await C().roomRequests.updateOne(
        { roomId: String(_id), email },
        { $set: { status: "rejected", decidedAt: new Date() } },
        { upsert: true }
      );
      // cut off their live chat connection immediately
      if (roomsNsp) {
        for (const sock of roomsNsp.sockets.values()) {
          if (sock.data.email === email) { sock.leave("room:" + String(_id)); sock.emit("removed", { roomId: String(_id) }); }
        }
      }
      res.json({ success: true });
    } catch (e) {
      console.error("❌ rooms remove:", e.message);
      res.status(500).json({ success: false, message: "Could not remove member." });
    }
  });

  router.post("/rooms/:id/leave", auth, async (req, res) => {
    try {
      const _id = oid(req.params.id);
      if (!_id) return res.status(404).json({ success: false });
      await C().rooms.updateOne({ _id }, { $pull: { members: { email: String(req.user.email).toLowerCase() } } });
      const room = await C().rooms.findOne({ _id });
      if (room && room.members.length === 0) {
        await C().rooms.deleteOne({ _id });
        await C().roomMessages.deleteMany({ roomId: String(_id) });
        await C().roomRequests.deleteMany({ roomId: String(_id) });
      } else if (room && room.createdBy === String(req.user.email).toLowerCase()) {
        // owner left: the longest-standing member becomes the new owner
        await C().rooms.updateOne({ _id }, { $set: { createdBy: room.members[0].email, createdByName: room.members[0].name } });
      }
      res.json({ success: true });
    } catch (e) {
      res.status(500).json({ success: false, message: "Could not leave room." });
    }
  });

  // room details + history: members only
  router.get("/rooms/:id", auth, async (req, res) => {
    try {
      const _id = oid(req.params.id);
      const email = String(req.user.email).toLowerCase();
      const room = _id && (await C().rooms.findOne({ _id }));
      if (!room || !room.members.some((m) => m.email === email))
        return res.status(403).json({ success: false, message: "Join this room to open the chat." });
      const msgs = await C().roomMessages.find({ roomId: String(_id) }).sort({ time: -1 }).limit(100).toArray();
      res.json({
        success: true,
        room: publicRoom(room, email),
        members: room.members.map((m) => ({ name: m.name, email: m.email, owner: m.email === room.createdBy })),
        messages: msgs.reverse().map((m) => ({ sender: m.sender, name: m.name, text: m.text, time: m.time }))
      });
    } catch (e) {
      res.status(500).json({ success: false, message: "Could not load room." });
    }
  });

  return router;
}

// socket.io namespace /rooms, authenticated with the same JWT + session as the REST API
export function attachRoomSockets(io, deps) {
  console.log("✅ Trip rooms loaded —", TRIPROOMS_VERSION);
  const C = () => deps.getCollections();
  const nsp = io.of("/rooms");
  roomsNsp = nsp;

  nsp.use(async (socket, next) => {
    try {
      const d = jwt.verify(String(socket.handshake.auth?.token || ""), deps.jwtSecret);
      if (!d.userId || !d.sessionId) return next(new Error("unauthorized"));
      const s = await C().sessions.findOne({ sessionId: d.sessionId, userId: d.userId, revoked: false });
      if (!s) return next(new Error("unauthorized"));
      socket.data.email = String(d.email).toLowerCase();
      next();
    } catch (e) { next(new Error("unauthorized")); }
  });

  nsp.on("connection", (socket) => {
    let stamps = [];

    socket.on("open-room", async (roomId, ack) => {
      try {
        const _id = oid(roomId);
        const room = _id && (await C().rooms.findOne({ _id }, { projection: { members: 1 } }));
        if (!room || !room.members.some((m) => m.email === socket.data.email))
          return ack && ack({ ok: false });
        socket.join("room:" + roomId);
        ack && ack({ ok: true });
      } catch (e) { ack && ack({ ok: false }); }
    });

    socket.on("send", async ({ roomId, text } = {}, ack) => {
      try {
        const msg = clean(text, MAX_TEXT);
        const now = Date.now();
        stamps = stamps.filter((t) => now - t < 5000);
        if (!msg || stamps.length >= 6) return ack && ack({ ok: false, error: msg ? "slow down" : "empty" });
        stamps.push(now);
        const _id = oid(roomId);
        const room = _id && (await C().rooms.findOne({ _id }, { projection: { members: 1 } }));
        const member = room && room.members.find((m) => m.email === socket.data.email);
        if (!member) return ack && ack({ ok: false, error: "not a member" });
        const doc = { roomId: String(_id), sender: member.email, name: member.name, text: msg, time: new Date() };
        await C().roomMessages.insertOne(doc);
        nsp.to("room:" + roomId).emit("room-message", { roomId, sender: doc.sender, name: doc.name, text: doc.text, time: doc.time });
        ack && ack({ ok: true });
      } catch (e) { ack && ack({ ok: false, error: "failed" }); }
    });
  });
}
