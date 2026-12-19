import test from "node:test";
import assert from "node:assert/strict";
import { Database } from "../server/database.ts";
import { AppError, AuthService, ChatService } from "../server/services.ts";

async function fixture() {
  const db = new Database(":memory:"),
    auth = new AuthService(db),
    chat = new ChatService(db),
    a = await auth.register(
      "alice",
      "Alice Example",
      "correct horse battery staple",
    ),
    b = await auth.register("bob", "Bob Example", "another safe passphrase");
  return { db, auth, chat, a, b };
}
test("registers users, normalizes usernames, and rejects invalid data and duplicates", async () => {
  const { db, auth } = await fixture();
  assert.equal(auth.authenticate("bad"), undefined);
  await assert.rejects(
    () => auth.register("ab", "Alice", "a long enough password"),
    AppError,
  );
  await assert.rejects(
    () => auth.register("carol", "", "a long enough password"),
    AppError,
  );
  await assert.rejects(() => auth.register("carol", "Carol", "short"), AppError);
  await assert.rejects(
    () => auth.register("alice", "Alice", "another long password"),
    AppError,
  );
  db.close();
});
test("stores salted scrypt hashes and verifies them asynchronously", async () => {
  const { db, auth } = await fixture();
  const stored = db.getUserByUsername("alice")?.passwordHash ?? "";
  assert.match(stored, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.equal(stored.includes("correct horse battery staple"), false);
  await auth.register("dana", "Dana Example", "correct horse battery staple");
  assert.notEqual(db.getUserByUsername("dana")?.passwordHash, stored);
  assert.equal(
    (await auth.login("alice", "correct horse battery staple")).user.username,
    "alice",
  );
  assert.equal(
    (await auth.login("DANA", "correct horse battery staple")).user.username,
    "dana",
  );
  db.close();
});
test("creates sessions, authenticates them, and logs out", async () => {
  const { db, auth, a } = await fixture();
  assert.equal(auth.authenticate(a.token)?.id, a.user.id);
  assert.equal(auth.authenticate("nonsense"), undefined);
  auth.logout(a.token);
  assert.equal(auth.authenticate(a.token), undefined);
  db.close();
});
test("login uses normalized names and rejects wrong passwords", async () => {
  const { db, auth } = await fixture();
  assert.equal(
    (await auth.login("ALICE", "correct horse battery staple")).user.username,
    "alice",
  );
  await assert.rejects(() => auth.login("alice", "wrong password"), AppError);
  await assert.rejects(
    () => auth.login("missing", "correct horse battery staple"),
    AppError,
  );
  db.close();
});
test("validates profile fields and persists profile edits", async () => {
  const { db, a } = await fixture();
  const updated = db.updateProfile(a.user.id, "Alice A", "A short bio");
  assert.equal(updated?.displayName, "Alice A");
  assert.equal(updated?.bio, "A short bio");
  assert.equal(db.updateProfile("missing", "x", ""), undefined);
  db.close();
});
test("searches users by username prefix without listing the directory", async () => {
  const { db, a, b } = await fixture();
  assert.deepEqual(
    db.searchUsers("bo", a.user.id).map((u) => u.username),
    ["bob"],
  );
  assert.equal(
    db.searchUsers("al", a.user.id).some((u) => u.id === a.user.id),
    false,
  );
  assert.equal(db.searchUsers("zz", a.user.id).length, 0);
  assert.equal(db.searchUsers("bo", b.user.id).length, 0);
  db.close();
});
test("tracks per-user media usage for quotas", async () => {
  const { db, a, b } = await fixture();
  db.saveMedia("image-1", a.user.id, "image/png", 8);
  db.saveMedia("image-2", a.user.id, "image/png", 12);
  db.saveMedia("image-3", b.user.id, "image/png", 40);
  assert.equal(db.mediaUsage(a.user.id), 20);
  assert.equal(db.mediaUsage(b.user.id), 40);
  db.close();
});
test("creates group conversations with unique members and checks access", async () => {
  const { db, chat, a, b } = await fixture();
  const c = chat.createConversation(a.user, {
    name: "Friends",
    memberIds: [b.user.id, b.user.id],
  });
  assert.equal(c.members.length, 2);
  assert.equal(
    db.listConversations(a.user.id).some((x) => x.id === c.id),
    true,
  );
  assert.equal(db.isMember(c.id, b.user.id), true);
  assert.equal(db.isMember(c.id, "missing"), false);
  assert.throws(
    () => chat.createConversation(a.user, { name: "", memberIds: [] }),
    AppError,
  );
  assert.throws(
    () =>
      chat.createConversation(a.user, { name: "No one", memberIds: ["missing"] }),
    AppError,
  );
  db.close();
});
test("creates reusable direct conversations", async () => {
  const { db, chat, a, b } = await fixture();
  const first = chat.createConversation(a.user, {
      kind: "direct",
      memberIds: [b.user.id],
    }),
    second = chat.createConversation(a.user, {
      kind: "direct",
      memberIds: [b.user.id],
    });
  assert.equal(first.kind, "direct");
  assert.equal(first.id, second.id);
  assert.equal(first.name, b.user.displayName);
  assert.throws(
    () =>
      chat.createConversation(a.user, { kind: "direct", memberIds: [a.user.id] }),
    AppError,
  );
  db.close();
});
test("sends bounded text only to conversation members", async () => {
  const { db, chat, a, b } = await fixture();
  const room = db.createConversation(a.user.id, "Private", [], "group");
  const msg = chat.send(a.user, { conversationId: room.id, text: "  hello  " });
  assert.equal(msg.text, "hello");
  assert.equal(db.listMessages(room.id, undefined)[0].id, msg.id);
  assert.throws(
    () => chat.send(b.user, { conversationId: room.id, text: "no membership" }),
    AppError,
  );
  for (const input of [
    null,
    {},
    { conversationId: room.id, text: " " },
    { conversationId: room.id, text: "x".repeat(2001) },
  ])
    assert.throws(() => chat.send(a.user, input), AppError);
  db.close();
});
test("validates replies and edits only by the author", async () => {
  const { db, chat, a, b } = await fixture();
  const c = db.listConversations(a.user.id)[0],
    m = chat.send(a.user, { conversationId: c.id, text: "hello" });
  const reply = chat.send(a.user, {
    conversationId: c.id,
    text: "reply",
    replyTo: m.id,
  });
  assert.equal(reply.replyTo, m.id);
  assert.throws(
    () =>
      chat.send(a.user, {
        conversationId: c.id,
        text: "bad",
        replyTo: "missing",
      }),
    AppError,
  );
  assert.throws(() => chat.edit(b.user, m.id, "bad"), AppError);
  assert.throws(() => chat.edit(a.user, m.id, " "), AppError);
  assert.equal(chat.edit(a.user, m.id, "updated").text, "updated");
  db.close();
});
test("deletes own messages and toggles reactions", async () => {
  const { db, chat, a, b } = await fixture();
  const c = db.createConversation(a.user.id, "Private", [], "group"),
    m = chat.send(a.user, { conversationId: c.id, text: "hello" });
  assert.throws(() => chat.delete(b.user, m.id), AppError);
  assert.throws(() => chat.delete(a.user, "missing"), AppError);
  assert.equal(chat.react(a.user, m.id, "👍")["👍"].length, 1);
  assert.deepEqual(chat.react(a.user, m.id, "👍"), {});
  assert.throws(() => chat.react(b.user, m.id, "❤️"), AppError);
  assert.throws(() => chat.react(a.user, m.id, 123), AppError);
  chat.delete(a.user, m.id);
  assert.equal(db.getMessage(m.id), undefined);
  db.close();
});
test("supports bounded history, read markers, private search, reports, and media access", async () => {
  const { db, chat, a, b } = await fixture();
  const c = db.createConversation(a.user.id, "Private", [], "group");
  for (let i = 0; i < 60; i++)
    chat.send(a.user, { conversationId: c.id, text: `searchable ${i}` });
  const page = db.listMessages(c.id, undefined, 50);
  assert.equal(page.length, 50);
  const older = db.listMessages(
    c.id,
    `${page[0].createdAt}|${page[0].id}`,
    50,
  );
  assert.equal(older.length, 10);
  assert.equal(db.search(a.user.id, "SEARCHABLE").length, 50);
  assert.equal(db.search(b.user.id, "SEARCHABLE").length, 0);
  db.markRead(c.id, a.user.id);
  db.block(a.user.id, b.user.id);
  db.report(a.user.id, page[0].id, "spam");
  db.saveMedia("image-1", a.user.id, "image/png", 8);
  assert.equal(db.isMemberOfMedia("image-1", a.user.id), true);
  assert.equal(db.isMemberOfMedia("image-1", b.user.id), false);
  assert.equal(db.media("image-1")?.mimeType, "image/png");
  db.deleteMedia("image-1");
  db.close();
});
