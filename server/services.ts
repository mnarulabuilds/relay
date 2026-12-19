import {
  createHash,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import type { Database } from "./database.ts";
import type { Message, User } from "./types.ts";

const scrypt = promisify(scryptCallback) as (
  password: string,
  salt: string,
  keylen: number,
) => Promise<Buffer>;

export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
const tokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${derived.toString("hex")}`;
}
async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const actual = await scrypt(password, salt, 64),
    expected = Buffer.from(hash, "hex");
  return expected.length === actual.length && timingSafeEqual(actual, expected);
}

export class AuthService {
  private db: Database;
  constructor(db: Database) {
    this.db = db;
  }
  async register(
    usernameValue: unknown,
    displayValue: unknown,
    passwordValue: unknown,
  ): Promise<{ user: User; token: string }> {
    const username =
        typeof usernameValue === "string"
          ? usernameValue.trim().toLowerCase()
          : "",
      displayName = typeof displayValue === "string" ? displayValue.trim() : "",
      password = typeof passwordValue === "string" ? passwordValue : "";
    if (!/^[a-z0-9_]{3,24}$/.test(username))
      throw new AppError(
        400,
        "Username must be 3–24 letters, numbers, or underscores.",
      );
    if (displayName.length < 1 || displayName.length > 48)
      throw new AppError(400, "Display name must be 1–48 characters.");
    if (password.length < 12 || password.length > 128)
      throw new AppError(
        400,
        "Password must be between 12 and 128 characters.",
      );
    if (this.db.getUserByUsername(username))
      throw new AppError(409, "That username is already taken.");
    let user: User;
    try {
      user = this.db.createUser(
        username,
        displayName,
        await hashPassword(password),
      );
    } catch (error) {
      if (this.db.getUserByUsername(username))
        throw new AppError(409, "That username is already taken.");
      throw error;
    }
    return { user, token: this.newSession(user.id) };
  }
  async login(
    usernameValue: unknown,
    passwordValue: unknown,
  ): Promise<{ user: User; token: string }> {
    const username =
        typeof usernameValue === "string"
          ? usernameValue.trim().toLowerCase()
          : "",
      password = typeof passwordValue === "string" ? passwordValue : "",
      user = this.db.getUserByUsername(username);
    if (!user || !(await verifyPassword(password, user.passwordHash)))
      throw new AppError(401, "Username or password is incorrect.");
    return {
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        bio: user.bio,
        createdAt: user.createdAt,
      },
      token: this.newSession(user.id),
    };
  }
  authenticate(token: string | undefined): User | undefined {
    return token ? this.db.userForSession(tokenHash(token)) : undefined;
  }
  logout(token: string | undefined) {
    if (token) this.db.deleteSession(tokenHash(token));
  }
  private newSession(userId: string): string {
    const token = randomBytes(32).toString("base64url");
    this.db.saveSession(
      tokenHash(token),
      userId,
      new Date(Date.now() + 30 * 86400_000).toISOString(),
    );
    return token;
  }
}

export class ChatService {
  private db: Database;
  constructor(db: Database) {
    this.db = db;
  }
  send(user: User, input: unknown): Message {
    if (!input || typeof input !== "object")
      throw new AppError(400, "Invalid message.");
    const x = input as Record<string, unknown>;
    const conversationId =
        typeof x.conversationId === "string" ? x.conversationId : "",
      text = typeof x.text === "string" ? x.text.trim() : "",
      replyTo = typeof x.replyTo === "string" ? x.replyTo : undefined;
    if (!this.db.isMember(conversationId, user.id))
      throw new AppError(403, "You are not a member of that conversation.");
    const mediaId = typeof x.mediaId === "string" ? x.mediaId : undefined;
    if ((!text && !mediaId) || text.length > 2000)
      throw new AppError(
        400,
        "Add text or an attachment, with up to 2000 characters.",
      );
    if (mediaId && this.db.media(mediaId)?.ownerId !== user.id)
      throw new AppError(403, "Attachment is not available to this account.");
    if (
      replyTo &&
      this.db.getMessage(replyTo)?.conversationId !== conversationId
    )
      throw new AppError(
        400,
        "Reply must refer to a message in this conversation.",
      );
    return this.db.saveMessage(conversationId, user.id, text, replyTo, mediaId);
  }
  edit(user: User, id: string, textValue: unknown): Message {
    const m = this.db.getMessage(id),
      text = typeof textValue === "string" ? textValue.trim() : "";
    if (!m) throw new AppError(404, "Message not found.");
    if (m.senderId !== user.id)
      throw new AppError(403, "You can only edit your own messages.");
    if (!text || text.length > 2000)
      throw new AppError(400, "Enter 1 to 2000 characters.");
    return this.db.editMessage(id, text)!;
  }
  delete(user: User, id: string) {
    const m = this.db.getMessage(id);
    if (!m) throw new AppError(404, "Message not found.");
    if (m.senderId !== user.id)
      throw new AppError(403, "You can only delete your own messages.");
    this.db.deleteMessage(id);
  }
  react(user: User, id: string, emojiValue: unknown): Record<string, string[]> {
    const m = this.db.getMessage(id);
    if (!m) throw new AppError(404, "Message not found.");
    if (!this.db.isMember(m.conversationId, user.id))
      throw new AppError(403, "Not a conversation member.");
    if (typeof emojiValue !== "string" || !emojiValue || [...emojiValue].length > 8)
      throw new AppError(400, "Invalid reaction.");
    return this.db.toggleReaction(id, user.id, emojiValue);
  }
  createConversation(owner: User, input: unknown) {
    if (!input || typeof input !== "object")
      throw new AppError(400, "Invalid conversation.");
    const x = input as Record<string, unknown>,
      name = typeof x.name === "string" ? x.name.trim() : "",
      ids = Array.isArray(x.memberIds)
        ? x.memberIds
            .filter((i): i is string => typeof i === "string")
            .slice(0, 49)
        : [];
    if (x.kind === "direct") {
      if (ids.length !== 1 || ids[0] === owner.id)
        throw new AppError(400, "Choose one other account for a direct chat.");
      const contact=this.db.getUser(ids[0]);
      if(!contact)throw new AppError(400,"That user does not exist.");
      return this.db.findDirect(owner.id,contact.id) ?? this.db.createConversation(owner.id,contact.displayName,[contact.id],"direct");
    }
    if (!name || name.length > 64)
      throw new AppError(400, "Conversation name must be 1–64 characters.");
    if (
      Array.isArray(x.memberIds) &&
      (x.memberIds.length > 49 || x.memberIds.some((id) => typeof id !== "string"))
    )
      throw new AppError(400, "Choose up to 49 valid members.");
    if (ids.some((id) => !this.db.getUser(id)))
      throw new AppError(400, "One or more users do not exist.");
    return this.db.createConversation(owner.id, name, ids, "group");
  }
}
