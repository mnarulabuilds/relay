import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { Conversation, Message, User } from "./types.ts";

export class Database {
  private db: DatabaseSync;
  constructor(path = process.env.DATABASE_PATH ?? "./data/relay.sqlite") {
    const file = path === ":memory:" ? path : resolve(path);
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('direct','group')), created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memberships(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(conversation_id,user_id));
      CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, sender_id TEXT NOT NULL REFERENCES users(id), text TEXT NOT NULL, created_at TEXT NOT NULL, edited_at TEXT, reply_to TEXT REFERENCES messages(id), media_id TEXT REFERENCES media(id));
      CREATE INDEX IF NOT EXISTS messages_conversation_date ON messages(conversation_id,created_at DESC);
      CREATE TABLE IF NOT EXISTS reactions(message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id,emoji));
      CREATE TABLE IF NOT EXISTS read_receipts(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,last_read_at TEXT NOT NULL,PRIMARY KEY(conversation_id,user_id));
      CREATE TABLE IF NOT EXISTS user_blocks(blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,created_at TEXT NOT NULL,PRIMARY KEY(blocker_id,blocked_id));
      CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,reporter_id TEXT NOT NULL REFERENCES users(id),message_id TEXT REFERENCES messages(id),reason TEXT NOT NULL,created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, mime_type TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS subscriptions(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, plan TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'inactive', updated_at TEXT NOT NULL);
    `);
    const messageColumns = this.db
      .prepare("PRAGMA table_info(messages)")
      .all() as { name: string }[];
    if (!messageColumns.some((c) => c.name === "media_id"))
      this.db.exec(
        "ALTER TABLE messages ADD COLUMN media_id TEXT REFERENCES media(id)",
      );
  }
  createUser(
    username: string,
    displayName: string,
    passwordHash: string,
  ): User {
    const id = randomUUID(),
      createdAt = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO users(id,username,display_name,password_hash,created_at) VALUES(?,?,?,?,?)",
      )
      .run(id, username, displayName, passwordHash, createdAt);
    this.db
      .prepare(
        "INSERT INTO conversations(id,name,kind,created_at) VALUES('general','General','group',?) ON CONFLICT(id) DO NOTHING",
      )
      .run(createdAt);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO memberships(conversation_id,user_id) VALUES('general',?)",
      )
      .run(id);
    return { id, username, displayName, bio: "", createdAt };
  }
  getUserByUsername(
    username: string,
  ): (User & { passwordHash: string }) | undefined {
    const r = this.db
      .prepare(
        "SELECT id,username,display_name AS displayName,bio,password_hash AS passwordHash,created_at AS createdAt FROM users WHERE username=?",
      )
      .get(username) as (User & { passwordHash: string }) | undefined;
    return r;
  }
  getUser(id: string): User | undefined {
    return this.db
      .prepare(
        "SELECT id,username,display_name AS displayName,bio,created_at AS createdAt FROM users WHERE id=?",
      )
      .get(id) as User | undefined;
  }
  searchUsers(query: string, excludeUserId: string, limit = 20): User[] {
    const escaped = query.replace(/[\\%_]/g, "\\$&");
    return this.db
      .prepare(
        "SELECT id,username,display_name AS displayName,bio,created_at AS createdAt FROM users WHERE id<>? AND username LIKE ? ESCAPE '\\' ORDER BY username LIMIT ?",
      )
      .all(excludeUserId, `${escaped}%`, limit) as unknown as User[];
  }
  mediaUsage(ownerId: string): number {
    const row = this.db
      .prepare(
        "SELECT COALESCE(SUM(size),0) AS total FROM media WHERE owner_id=?",
      )
      .get(ownerId) as { total: number };
    return Number(row.total);
  }
  listBlockedUsers(userId: string): User[] {
    return this.db
      .prepare(
        "SELECT u.id,u.username,u.display_name AS displayName,u.bio,u.created_at AS createdAt FROM user_blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY u.username",
      )
      .all(userId) as unknown as User[];
  }
  updateProfile(
    id: string,
    displayName: string,
    bio: string,
  ): User | undefined {
    this.db
      .prepare("UPDATE users SET display_name=?,bio=? WHERE id=?")
      .run(displayName, bio, id);
    return this.getUser(id);
  }
  saveSession(hash: string, userId: string, expiresAt: string) {
    this.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(hash, userId, expiresAt);
  }
  userForSession(hash: string): User | undefined {
    this.db
      .prepare("DELETE FROM sessions WHERE expires_at < ?")
      .run(new Date().toISOString());
    const r = this.db
      .prepare(
        "SELECT u.id,u.username,u.display_name AS displayName,u.bio,u.created_at AS createdAt FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?",
      )
      .get(hash, new Date().toISOString());
    return r as User | undefined;
  }
  deleteSession(hash: string) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash=?").run(hash);
  }
  listConversations(userId: string): Conversation[] {
    return (
      this.db
        .prepare(
          "SELECT c.id,c.name,c.kind,c.created_at AS createdAt FROM conversations c JOIN memberships m ON m.conversation_id=c.id WHERE m.user_id=? ORDER BY c.created_at",
        )
        .all(userId) as Omit<Conversation, "members">[]
    ).map((c) => ({ ...c, members: this.members(c.id) }));
  }
  members(conversationId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT user_id AS id FROM memberships WHERE conversation_id=?",
        )
        .all(conversationId) as { id: string }[]
    ).map((x) => x.id);
  }
  isMember(conversationId: string, userId: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM memberships WHERE conversation_id=? AND user_id=?",
      )
      .get(conversationId, userId);
  }
  createConversation(
    owner: string,
    name: string,
    memberIds: string[],
    kind: "direct" | "group",
  ): Conversation {
    const id = randomUUID(),
      createdAt = new Date().toISOString();
    const insert = this.db.prepare("INSERT INTO memberships VALUES(?,?)");
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO conversations VALUES(?,?,?,?)")
        .run(id, name, kind, createdAt);
      for (const uid of new Set([owner, ...memberIds])) insert.run(id, uid);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return { id, name, kind, createdAt, members: this.members(id) };
  }
  getConversation(id: string): Conversation | undefined {
    const c = this.db
      .prepare(
        "SELECT id,name,kind,created_at AS createdAt FROM conversations WHERE id=?",
      )
      .get(id) as Omit<Conversation, "members"> | undefined;
    return c ? { ...c, members: this.members(id) } : undefined;
  }
  findDirect(firstUser:string,secondUser:string):Conversation|undefined {
    const row=this.db.prepare("SELECT c.id,c.name,c.kind,c.created_at AS createdAt FROM conversations c JOIN memberships m ON m.conversation_id=c.id WHERE c.kind='direct' AND m.user_id IN (?,?) GROUP BY c.id HAVING COUNT(DISTINCT m.user_id)=2 AND COUNT(*)=2 LIMIT 1").get(firstUser,secondUser) as Omit<Conversation,"members">|undefined;
    return row?{...row,members:this.members(row.id)}:undefined;
  }
  listMessages(
    conversationId: string,
    before: string | undefined,
    limit = 50,
  ): Message[] {
    const [stamp, cursorId] = before?.split("|", 2) ?? [];
    const rows = this.db
      .prepare(
        `SELECT m.id,m.conversation_id AS conversationId,m.sender_id AS senderId,u.username,u.display_name AS displayName,m.text,m.created_at AS createdAt,m.edited_at AS editedAt,m.reply_to AS replyTo,m.media_id AS mediaId,a.mime_type AS mediaType FROM messages m JOIN users u ON u.id=m.sender_id LEFT JOIN media a ON a.id=m.media_id WHERE m.conversation_id=? ${stamp ? "AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))" : ""} ORDER BY m.created_at DESC,m.id DESC LIMIT ?`,
      )
      .all(
        ...(stamp
          ? [conversationId, stamp, stamp, cursorId ?? "", limit]
          : [conversationId, limit]),
      ) as unknown as Omit<Message, "reactions">[];
    return rows
      .reverse()
      .map((m) => ({ ...m, reactions: this.getReactions(m.id) }));
  }
  getMessage(id: string): (Message & { senderId: string }) | undefined {
    const m = this.db
      .prepare(
        "SELECT m.id,m.conversation_id AS conversationId,m.sender_id AS senderId,u.username,u.display_name AS displayName,m.text,m.created_at AS createdAt,m.edited_at AS editedAt,m.reply_to AS replyTo,m.media_id AS mediaId,a.mime_type AS mediaType FROM messages m JOIN users u ON u.id=m.sender_id LEFT JOIN media a ON a.id=m.media_id WHERE m.id=?",
      )
      .get(id) as Omit<Message, "reactions"> | undefined;
    return m ? { ...m, reactions: this.getReactions(id) } : undefined;
  }
  saveMessage(
    conversationId: string,
    senderId: string,
    text: string,
    replyTo?: string,
    mediaId?: string,
  ): Message {
    const id = randomUUID(),
      createdAt = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO messages(id,conversation_id,sender_id,text,created_at,reply_to,media_id) VALUES(?,?,?,?,?,?,?)",
      )
      .run(
        id,
        conversationId,
        senderId,
        text,
        createdAt,
        replyTo ?? null,
        mediaId ?? null,
      );
    return this.getMessage(id)!;
  }
  saveMedia(id: string, ownerId: string, mimeType: string, size: number) {
    this.db
      .prepare("INSERT INTO media VALUES(?,?,?,?,?)")
      .run(id, ownerId, mimeType, size, new Date().toISOString());
  }
  media(
    id: string,
  ): { ownerId: string; mimeType: string; size: number } | undefined {
    return this.db
      .prepare(
        "SELECT owner_id AS ownerId,mime_type AS mimeType,size FROM media WHERE id=?",
      )
      .get(id) as
      | { ownerId: string; mimeType: string; size: number }
      | undefined;
  }
  isMemberOfMedia(id: string, userId: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM media a WHERE a.id=? AND (a.owner_id=? OR EXISTS(SELECT 1 FROM messages m JOIN memberships mem ON mem.conversation_id=m.conversation_id WHERE m.media_id=a.id AND mem.user_id=?))",
      )
      .get(id, userId, userId);
  }
  deleteMedia(id: string) {
    this.db.prepare("DELETE FROM media WHERE id=?").run(id);
  }
  editMessage(id: string, text: string): Message | undefined {
    this.db
      .prepare("UPDATE messages SET text=?,edited_at=? WHERE id=?")
      .run(text, new Date().toISOString(), id);
    return this.getMessage(id);
  }
  deleteMessage(id: string) {
    this.db.prepare("DELETE FROM messages WHERE id=?").run(id);
  }
  markRead(conversationId: string, userId: string) {
    this.db
      .prepare(
        "INSERT INTO read_receipts VALUES(?,?,?) ON CONFLICT(conversation_id,user_id) DO UPDATE SET last_read_at=excluded.last_read_at",
      )
      .run(conversationId, userId, new Date().toISOString());
  }
  block(blockerId: string, blockedId: string) {
    this.db
      .prepare("INSERT OR IGNORE INTO user_blocks VALUES(?,?,?)")
      .run(blockerId, blockedId, new Date().toISOString());
  }
  unblock(blockerId: string, blockedId: string) {
    this.db.prepare("DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?").run(blockerId, blockedId);
  }
  listBlocked(userId: string): string[] {
    return (this.db.prepare("SELECT blocked_id AS id FROM user_blocks WHERE blocker_id=?").all(userId) as {id:string}[]).map((x)=>x.id);
  }
  report(reporterId: string, messageId: string | undefined, reason: string) {
    this.db
      .prepare("INSERT INTO reports VALUES(?,?,?,?,?)")
      .run(
        randomUUID(),
        reporterId,
        messageId ?? null,
        reason,
        new Date().toISOString(),
      );
  }
  search(userId: string, q: string): Message[] {
    const rows = this.db
      .prepare(
        "SELECT m.id,m.conversation_id AS conversationId,m.sender_id AS senderId,u.username,u.display_name AS displayName,m.text,m.created_at AS createdAt,m.edited_at AS editedAt,m.reply_to AS replyTo,m.media_id AS mediaId,a.mime_type AS mediaType FROM messages m JOIN memberships mem ON mem.conversation_id=m.conversation_id AND mem.user_id=? JOIN users u ON u.id=m.sender_id LEFT JOIN media a ON a.id=m.media_id WHERE instr(lower(m.text),lower(?))>0 ORDER BY m.created_at DESC LIMIT 50",
      )
      .all(userId, q) as Omit<Message, "reactions">[];
    return rows.map((m) => ({ ...m, reactions: this.getReactions(m.id) }));
  }
  toggleReaction(
    messageId: string,
    userId: string,
    emoji: string,
  ): Record<string, string[]> {
    const exists = this.db
      .prepare(
        "SELECT 1 FROM reactions WHERE message_id=? AND user_id=? AND emoji=?",
      )
      .get(messageId, userId, emoji);
    if (exists)
      this.db
        .prepare(
          "DELETE FROM reactions WHERE message_id=? AND user_id=? AND emoji=?",
        )
        .run(messageId, userId, emoji);
    else
      this.db
        .prepare("INSERT INTO reactions VALUES(?,?,?)")
        .run(messageId, userId, emoji);
    return this.getReactions(messageId);
  }
  private getReactions(messageId: string): Record<string, string[]> {
    const rows = this.db
      .prepare(
        "SELECT emoji,user_id AS userId FROM reactions WHERE message_id=?",
      )
      .all(messageId) as { emoji: string; userId: string }[];
    const out: Record<string, string[]> = {};
    for (const r of rows) (out[r.emoji] ??= []).push(r.userId);
    return out;
  }
  close() {
    this.db.close();
  }
}
