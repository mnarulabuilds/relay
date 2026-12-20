import { parseMediaQuota } from "./config.ts";
import express from "express";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Server } from "socket.io";
import { Database } from "./database.ts";
import { AppError, AuthService, ChatService } from "./services.ts";
import type { User } from "./types.ts";

const origin = process.env.PUBLIC_ORIGIN ?? "http://localhost:3000",
  publicOrigin = (() => {
    try {
      return new URL(origin).origin;
    } catch {
      return origin;
    }
  })(),
  app = express(),
  server = createServer(app),
  db = new Database(),
  auth = new AuthService(db),
  chat = new ChatService(db),
  uploads = resolve(process.env.MEDIA_PATH ?? "./data/media"),
  mediaQuotaBytes = parseMediaQuota(process.env.MEDIA_QUOTA_BYTES);
app.disable("x-powered-by");
app.set("trust proxy", process.env.TRUST_PROXY === "1");
app.use((_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  res.setHeader("X-Frame-Options", "DENY");
  next();
});
app.use(express.json({ limit: "32kb" }));
const cookieName = "relay_session",
  mutatingMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]),
  secure =
    process.env.NODE_ENV === "production" && publicOrigin.startsWith("https:");
function requestOrigin(req: express.Request): string | undefined {
  const header = req.headers.origin;
  if (typeof header === "string" && header && header !== "null") return header;
  const referer = req.headers.referer;
  if (typeof referer !== "string" || !referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}
app.use((req, res, next) => {
  if (!mutatingMethods.has(req.method) || !cookie(req)) return next();
  if (requestOrigin(req) !== publicOrigin)
    return res.status(403).json({ error: "Request origin is not allowed." });
  next();
});
function cookie(req: express.Request): string | undefined {
  const h = req.headers.cookie ?? "";
  return h
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
}
function setCookie(res: express.Response, token: string) {
  res.setHeader(
    "Set-Cookie",
    `${cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure ? "; Secure" : ""}`,
  );
}
function clearCookie(res: express.Response) {
  res.setHeader(
    "Set-Cookie",
    `${cookieName}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? "; Secure" : ""}`,
  );
}
function current(req: express.Request): User {
  const user = auth.authenticate(cookie(req));
  if (!user) throw new AppError(401, "Sign in to continue.");
  return user;
}
function route(fn: (req: express.Request, res: express.Response) => unknown) {
  return (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    try {
      Promise.resolve(fn(req, res)).catch(next);
    } catch (e) {
      next(e);
    }
  };
}
function rateLimit(options: {
  windowMs: number;
  max: number;
  message: string;
}) {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  return (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    const key = req.ip ?? "unknown",
      now = Date.now(),
      item = attempts.get(key);
    if (!item || item.resetAt < now) {
      attempts.set(key, { count: 1, resetAt: now + options.windowMs });
      if (attempts.size > 10_000)
        for (const [ip, attempt] of attempts)
          if (attempt.resetAt < now) attempts.delete(ip);
      return next();
    }
    if (item.count >= options.max)
      return res.status(429).json({ error: options.message });
    item.count++;
    next();
  };
}
const limitAuth = rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    message: "Too many sign-in attempts. Try again in 15 minutes.",
  }),
  limitUpload = rateLimit({
    windowMs: 15 * 60_000,
    max: 20,
    message: "Too many uploads. Try again later.",
  }),
  limitSearch = rateLimit({
    windowMs: 60_000,
    max: 30,
    message: "Too many searches. Try again later.",
  }),
  limitReports = rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    message: "Too many reports. Try again later.",
  }),
  limitConversations = rateLimit({
    windowMs: 15 * 60_000,
    max: 20,
    message: "Too many conversations created. Try again later.",
  });
let io: Server;
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.post(
  "/api/auth/register",
  limitAuth,
  route(async (req, res) => {
    const { user, token } = await auth.register(
      req.body?.username,
      req.body?.displayName,
      req.body?.password,
    );
    setCookie(res, token);
    res.status(201).json({ user });
  }),
);
app.post(
  "/api/auth/login",
  limitAuth,
  route(async (req, res) => {
    const { user, token } = await auth.login(
      req.body?.username,
      req.body?.password,
    );
    setCookie(res, token);
    res.json({ user });
  }),
);
app.post(
  "/api/auth/logout",
  route((req, res) => {
    auth.logout(cookie(req));
    clearCookie(res);
    res.status(204).end();
  }),
);
app.get(
  "/api/me",
  route((req, res) => res.json({ user: current(req) })),
);
app.get("/api/sponsor", route((req,res)=>{
  current(req);
  const title=process.env.SPONSOR_TITLE?.trim()??"",text=process.env.SPONSOR_TEXT?.trim()??"",rawUrl=process.env.SPONSOR_URL?.trim()??"";
  let url="";
  try { const parsed=new URL(rawUrl); if(parsed.protocol==="https:"||parsed.protocol==="http:")url=parsed.toString(); } catch {}
  if(!title||!text||!url)return res.json({sponsor:null});
  res.json({sponsor:{title:title.slice(0,80),text:text.slice(0,180),url}});
}));
app.patch(
  "/api/me",
  route(async (req, res) => {
    const user = current(req),
      name =
        typeof req.body?.displayName === "string"
          ? req.body.displayName.trim()
          : "",
      bio = typeof req.body?.bio === "string" ? req.body.bio.trim() : "";
    if (!name || name.length > 48 || bio.length > 240)
      throw new AppError(
        400,
        "Display name must be 1–48 characters and bio at most 240.",
      );
    const updated = db.updateProfile(user.id, name, bio)!;
    for (const socket of await io.in(`user:${user.id}`).fetchSockets())
      Object.assign(socket.data.user as User, updated);
    io.to(`user:${user.id}`).emit("user:updated", updated);
    res.json({ user: updated });
  }),
);
app.get(
  "/api/users",
  limitSearch,
  route((req, res) => {
    const user = current(req),
      q =
        typeof req.query.q === "string"
          ? req.query.q.trim().toLowerCase()
          : "";
    if (!/^[a-z0-9_]{2,24}$/.test(q))
      throw new AppError(
        400,
        "Search by username with 2–24 letters, numbers, or underscores.",
      );
    res.json({ users: db.searchUsers(q, user.id) });
  }),
);
app.get(
  "/api/blocks",
  route((req, res) => {
    const user = current(req);
    res.json({
      userIds: db.listBlocked(user.id),
      users: db.listBlockedUsers(user.id),
    });
  }),
);
app.get(
  "/api/conversations",
  route((req, res) =>
    res.json({ conversations: db.listConversations(current(req).id) }),
  ),
);
app.post(
  "/api/conversations",
  limitConversations,
  route((req, res) => {
    const c = chat.createConversation(current(req), req.body);
    for (const memberId of c.members)
      io.to(`user:${memberId}`).emit("conversation:created", c);
    res.status(201).json({ conversation: c });
  }),
);
app.get(
  "/api/conversations/:id/messages",
  route((req, res) => {
    const user = current(req),
      id = String(req.params.id);
    if (!db.isMember(id, user.id))
      throw new AppError(403, "Not a conversation member.");
    const before =
      typeof req.query.before === "string" ? req.query.before : undefined;
    res.json({ messages: db.listMessages(id, before, 50) });
  }),
);
app.get(
  "/api/search",
  limitSearch,
  route((req, res) => {
    const user = current(req),
      q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    if (q.length < 2 || q.length > 100)
      throw new AppError(400, "Search must be 2–100 characters.");
    res.json({ messages: db.search(user.id, q) });
  }),
);
app.post(
  "/api/conversations/:id/read",
  route((req, res) => {
    const user = current(req),
      id = String(req.params.id);
    if (!db.isMember(id, user.id))
      throw new AppError(403, "Not a conversation member.");
    db.markRead(id, user.id);
    res.status(204).end();
  }),
);
app.post(
  "/api/users/:id/block",
  route((req, res) => {
    const user = current(req),
      target = String(req.params.id);
    if (user.id === target || !db.getUser(target))
      throw new AppError(400, "Invalid user.");
    db.block(user.id, target);
    io.to(`user:${user.id}`).emit("user:blocked", { userId: target });
    res.status(204).end();
  }),
);
app.delete("/api/users/:id/block", route((req,res)=>{
  const user=current(req), target=String(req.params.id);
  db.unblock(user.id,target);
  io.to(`user:${user.id}`).emit("user:unblocked",{userId:target});
  res.status(204).end();
}));
app.post(
  "/api/reports",
  limitReports,
  route((req, res) => {
    const user = current(req),
      messageId =
        typeof req.body?.messageId === "string"
          ? req.body.messageId
          : undefined,
      reason =
        typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (!reason || reason.length > 500)
      throw new AppError(400, "Provide a short report reason.");
    if (messageId) {
      const m = db.getMessage(messageId);
      if (!m || !db.isMember(m.conversationId, user.id))
        throw new AppError(404, "Message not found.");
    }
    db.report(user.id, messageId, reason);
    res.status(202).json({ accepted: true });
  }),
);
app.get(
  "/api/subscription",
  route((req, res) => {
    const user = current(req);
    res.json({
      plan: "free",
      status: "inactive",
      availablePlans: [
        {
          id: "plus",
          name: "Relay Plus",
          features: [
            "Larger uploads",
            "More media storage",
            "Custom themes",
            "Advanced search",
          ],
        },
      ],
    });
  }),
);
app.post(
  "/api/subscription/checkout",
  route((req, res) => {
    current(req);
    res
      .status(501)
      .json({
        error:
          "Payments are not configured yet. Add a payment provider and verified webhook before enabling subscriptions.",
      });
  }),
);
const rawUpload = express.raw({
  type: ["image/jpeg", "image/png", "image/webp", "image/gif"],
  limit: "10mb",
});
app.post(
  "/api/media",
  limitUpload,
  (req, res, next) => {
    if (!cookie(req) || !auth.authenticate(cookie(req)))
      return next(new AppError(401, "Sign in to continue."));
    rawUpload(req, res, next);
  },
  route(async (req, res) => {
    const user = current(req),
      body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || !body.length)
      throw new AppError(400, "Upload an image file.");
    const type = req.headers["content-type"]?.split(";")[0] ?? "",
      valid =
        (type === "image/jpeg" && body[0] === 255 && body[1] === 216) ||
        (type === "image/png" &&
          body
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
        (type === "image/gif" &&
          ["GIF87a", "GIF89a"].includes(body.subarray(0, 6).toString())) ||
        (type === "image/webp" &&
          body.subarray(0, 4).toString() === "RIFF" &&
          body.subarray(8, 12).toString() === "WEBP");
    if (!valid)
      throw new AppError(
        415,
        "Only valid JPEG, PNG, GIF, or WebP images are supported.",
      );
    if (db.mediaUsage(user.id) + body.length > mediaQuotaBytes)
      throw new AppError(413, "Media storage quota exceeded.");
    await mkdir(uploads, { recursive: true });
    const id = randomUUID(),
      path = join(uploads, id);
    await writeFile(path, body, { flag: "wx", mode: 0o600 });
    try {
      db.saveMedia(id, user.id, type, body.length);
    } catch (e) {
      await unlink(path);
      throw e;
    }
    res.status(201).json({ mediaId: id, mimeType: type, size: body.length });
  }),
);
app.get(
  "/api/media/:id",
  route(async (req, res) => {
    const user = current(req),
      id = String(req.params.id),
      m = db.media(id);
    if (!m || !db.isMemberOfMedia(id, user.id))
      throw new AppError(404, "Media not found.");
    const bytes = await readFile(join(uploads, id));
    res.setHeader("Content-Type", m.mimeType);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Length", bytes.length);
    res.send(bytes);
  }),
);
io = new Server(server, {
  transports: ["websocket"],
  maxHttpBufferSize: 16384,
  allowRequest: (req, done) => done(null, req.headers.origin === publicOrigin),
});
io.use((socket, next) => {
  const token = socket.handshake.headers.cookie
      ?.split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1),
    user = auth.authenticate(token);
  if (!user) return next(new Error("unauthorized"));
  socket.data.user = user;
  next();
});
const sendWindows = new Map<string, number>();
io.on("connection", (socket) => {
  const user = socket.data.user as User;
  socket.join(`user:${user.id}`);
  for (const c of db.listConversations(user.id)) socket.join(c.id);
  socket.emit("bootstrap", {
    user,
    conversations: db.listConversations(user.id),
  });
  const throttle = () => {
    const now = Date.now();
    if ((sendWindows.get(user.id) ?? 0) > now)
      throw new AppError(429, "Please wait before trying again.");
    sendWindows.set(user.id, now + 350);
    if (sendWindows.size > 10_000)
      for (const [id, until] of sendWindows)
        if (until < now) sendWindows.delete(id);
  };
  socket.on("join", (id: unknown) => {
    if (typeof id !== "string" || !db.isMember(id, user.id))
      return socket.emit("notice", "You cannot access that conversation.");
    socket.join(id);
    socket.emit("history", {
      conversationId: id,
      messages: db.listMessages(id, undefined, 50),
    });
  });
  socket.on(
    "send",
    (input: unknown, ack?: (response: { ok: boolean; error?: string }) => void) => {
    try {
      throttle();
      const m = chat.send(user, input);
      io.to(m.conversationId).emit("message", m);
      ack?.({ ok: true });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Message could not be sent.";
      socket.emit("notice", message);
      ack?.({ ok: false, error: message });
    }
    },
  );
  socket.on("typing", (id: unknown) => {
    if (typeof id === "string" && db.isMember(id, user.id))
      socket
        .to(id)
        .volatile.emit("typing", {
          conversationId: id,
          user: { id: user.id, displayName: user.displayName },
        });
  });
  socket.on("edit", (input: unknown) => {
    try {
      const x = input as { id?: unknown; text?: unknown };
      if (typeof x?.id !== "string")
        throw new AppError(400, "Invalid message.");
      const m = chat.edit(user, x.id, x.text);
      io.to(m.conversationId).emit("message:edited", m);
    } catch (e) {
      socket.emit(
        "notice",
        e instanceof Error ? e.message : "Could not edit message.",
      );
    }
  });
  socket.on("delete", (id: unknown) => {
    try {
      if (typeof id !== "string") throw new AppError(400, "Invalid message.");
      const m = db.getMessage(id);
      chat.delete(user, id);
      if (m) io.to(m.conversationId).emit("message:deleted", { id });
    } catch (e) {
      socket.emit(
        "notice",
        e instanceof Error ? e.message : "Could not delete message.",
      );
    }
  });
  socket.on("react", (input: unknown) => {
    try {
      const x = input as { id?: unknown; emoji?: unknown };
      if (typeof x?.id !== "string")
        throw new AppError(400, "Invalid reaction.");
      const m = db.getMessage(x.id);
      const reactions = chat.react(user, x.id, x.emoji);
      if (m)
        io.to(m.conversationId).emit("message:reactions", {
          id: m.id,
          reactions,
        });
    } catch (e) {
      socket.emit(
        "notice",
        e instanceof Error ? e.message : "Could not react.",
      );
    }
  });
  socket.on("read", (id: unknown) => {
    if (typeof id === "string" && db.isMember(id, user.id)) {
      db.markRead(id, user.id);
      io.to(id).emit("read", {
        conversationId: id,
        userId: user.id,
        at: new Date().toISOString(),
      });
    }
  });
});
app.use(express.static("dist", { index: "index.html", fallthrough: true }));
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (err instanceof AppError)
      return res.status(err.status).json({ error: err.message });
    if (err && typeof err === "object" && "status" in err) {
      const status = Number(err.status);
      if (status >= 400 && status < 500)
        return res.status(status).json({ error: "Invalid request." });
    }
    res.status(500).json({ error: "An unexpected server error occurred." });
  },
);
if (process.env.NODE_ENV !== "test")
  server.listen(
    Number(process.env.PORT ?? 3000),
    process.env.BIND_HOST ?? "127.0.0.1",
  );
const shutdown = () => {
  io.close(() => {
    db.close();
    process.exit(0);
  });
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
export { app, server, io, db };
