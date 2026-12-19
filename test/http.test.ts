import test from "node:test";
import assert from "node:assert/strict";
import { rm, unlink } from "node:fs/promises";
import { io as client } from "socket.io-client";

process.env.NODE_ENV = "test";
process.env.PUBLIC_ORIGIN = "http://localhost";
process.env.DATABASE_PATH = `/tmp/relay-http-${process.pid}.sqlite`;
process.env.MEDIA_PATH = `/tmp/relay-http-${process.pid}-media`;
process.env.SPONSOR_TITLE = "Relay sponsor";
process.env.SPONSOR_TEXT = "A useful service";
process.env.SPONSOR_URL = "https://example.com/";
const { server, io, db } = await import("../server/main.ts");

test("HTTP accounts, access controls, media and live conversation flow", async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  const request = (
    path: string,
    cookie?: string,
    init: RequestInit = {},
  ) =>
    fetch(base + path, {
      ...init,
      headers: {
        origin: process.env.PUBLIC_ORIGIN!,
        ...(init.body && !(init.body instanceof Uint8Array)
          ? { "content-type": "application/json" }
          : {}),
        ...(cookie ? { cookie } : {}),
        ...init.headers,
      },
    });
  const register = async (username: string) => {
    const r = await request("/api/auth/register", undefined, {
      method: "POST",
      body: JSON.stringify({
        username,
        displayName: username,
        password: "a very good passphrase",
      }),
    });
    assert.equal(r.status, 201);
    const body = await r.json() as { user: { id: string } };
    return { user: body.user, cookie: r.headers.get("set-cookie")!.split(";")[0] };
  };
  let aliceSocket: ReturnType<typeof client> | undefined;
  let bobSocket: ReturnType<typeof client> | undefined;
  try {
    assert.equal((await request("/health")).status, 200);
    const alice = await register("httpalice"), bob = await register("httpbob");
    assert.equal((await request("/api/me", alice.cookie)).status, 200);
    assert.equal((await request("/api/sponsor", alice.cookie)).status, 200);
    assert.equal((await request("/api/users", alice.cookie)).status, 400);
    const found = await request("/api/users?q=httpbob", alice.cookie);
    assert.equal(found.status, 200);
    assert.deepEqual(
      ((await found.json()) as { users: { username: string }[] }).users.map(
        (u) => u.username,
      ),
      ["httpbob"],
    );
    assert.equal((await request("/api/users?q=h", alice.cookie)).status, 400);
    assert.equal((await request("/api/blocks", alice.cookie)).status, 200);
    assert.equal((await request("/api/conversations", alice.cookie)).status, 200);
    assert.equal((await request("/api/me")).status, 401);
    assert.equal((await request("/api/conversations", bob.cookie)).status, 200);
    assert.equal(
      (
        await request("/api/conversations", alice.cookie, {
          method: "POST",
          headers: { origin: "https://evil.example" },
          body: JSON.stringify({ name: "Nope", memberIds: [] }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + "/api/conversations", {
          method: "POST",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "Nope", memberIds: [] }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + "/api/me", {
          method: "PATCH",
          headers: {
            cookie: alice.cookie,
            "content-type": "application/json",
            referer: `${process.env.PUBLIC_ORIGIN}/settings`,
          },
          body: JSON.stringify({ displayName: "Alice Referer", bio: "" }),
        })
      ).status,
      200,
    );

    const updated = await request("/api/me", alice.cookie, {
      method: "PATCH",
      body: JSON.stringify({ displayName: "Alice Updated", bio: "Hello" }),
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json() as {user:{displayName:string}}).user.displayName,"Alice Updated");
    assert.equal((await request("/api/me", alice.cookie, {
      method: "PATCH", body: JSON.stringify({ displayName: "", bio: "" }),
    })).status, 400);

    const forbidden = await request("/api/conversations/private/messages", bob.cookie);
    assert.equal(forbidden.status, 403);
    const created = await request("/api/conversations", alice.cookie, {
      method: "POST",
      body: JSON.stringify({ name: "HTTP room", memberIds: [bob.user.id] }),
    });
    assert.equal(created.status, 201);
    const { conversation } = await created.json() as {conversation:{id:string}};
    assert.equal((await request(`/api/conversations/${conversation.id}/messages`, bob.cookie)).status,200);
    assert.equal((await request(`/api/conversations/${conversation.id}/read`, bob.cookie,{method:"POST"})).status,204);
    assert.equal((await request(`/api/search?q=hello`,bob.cookie)).status,200);
    assert.equal((await request(`/api/search?q=x`,bob.cookie)).status,400);
    assert.equal((await request("/api/reports",bob.cookie,{method:"POST",body:JSON.stringify({reason:"spam"})})).status,202);
    assert.equal((await request(`/api/users/${alice.user.id}/block`,bob.cookie,{method:"POST"})).status,204);
    assert.equal((await request("/api/blocks",bob.cookie)).status,200);
    assert.equal((await request(`/api/users/${alice.user.id}/block`,bob.cookie,{method:"DELETE"})).status,204);
    assert.equal((await request("/api/subscription",alice.cookie)).status,200);
    assert.equal((await request("/api/subscription/checkout",alice.cookie,{method:"POST"})).status,501);

    const png = Buffer.from([137,80,78,71,13,10,26,10]);
    const upload = await request("/api/media",alice.cookie,{method:"POST",headers:{"content-type":"image/png"},body:png});
    assert.equal(upload.status,201);
    const {mediaId}=await upload.json() as {mediaId:string};
    assert.equal((await request(`/api/media/${mediaId}`,alice.cookie)).status,200);
    assert.equal((await request("/api/media",alice.cookie,{method:"POST",headers:{"content-type":"image/png"},body:Buffer.from("not an image")})).status,415);
    assert.equal((await request(`/api/media/${mediaId}`,bob.cookie)).status,404);

    const connect = (cookie: string) => client(base, {
      transports: ["websocket"],
      extraHeaders: { Cookie: cookie, Origin: process.env.PUBLIC_ORIGIN! },
    });
    bobSocket=connect(bob.cookie); aliceSocket=connect(alice.cookie);
    await Promise.all([bobSocket,aliceSocket].map((s)=>new Promise<void>((resolve,reject)=>{
      s.once("connect",()=>resolve()); s.once("connect_error",reject);
    })));
    const history = new Promise<void>((resolve)=>bobSocket!.once("history",()=>resolve()));
    bobSocket.emit("join",conversation.id); await history;
    const messageEvent = new Promise<{id:string;text:string}>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("Socket message timed out")),3000);
      bobSocket!.once("message",(message)=>{clearTimeout(timer);resolve(message);});
    });
    const ack = new Promise<{ok:boolean}>((resolve)=>aliceSocket!.emit("send",{
      conversationId:conversation.id,text:"hello from sockets",mediaId,
    },resolve));
    assert.equal((await ack).ok,true);
    const message=await messageEvent; assert.equal(message.text,"hello from sockets");
    assert.equal((await request("/api/search?q=hello",bob.cookie)).status,200);
    assert.equal((await request(`/api/media/${mediaId}`,bob.cookie)).status,200);
    await new Promise((resolve)=>setTimeout(resolve,400));
    const otherMessage = await new Promise<{id:string}>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("Media message timed out")),3000);
      bobSocket!.once("message",(m)=>{clearTimeout(timer);resolve(m);});
      aliceSocket!.emit("send",{conversationId:conversation.id,text:"image",mediaId});
    });
    assert.ok(otherMessage.id);
    const updatedEvent = new Promise<void>((resolve)=>bobSocket!.once("user:blocked",()=>resolve()));
    await request(`/api/users/${alice.user.id}/block`,bob.cookie,{method:"POST"});
    await updatedEvent;
    const readEvent=new Promise<void>((resolve)=>bobSocket!.once("read",()=>resolve()));
    aliceSocket.emit("read",conversation.id);
    await readEvent;
    aliceSocket.emit("typing",conversation.id);
    const logout=await request("/api/auth/logout",bob.cookie,{method:"POST"});
    assert.equal(logout.status,204);
    assert.equal((await request("/api/me",bob.cookie)).status,401);
    const invalidJson=await request("/api/auth/login",undefined,{method:"POST",headers:{"content-type":"application/json"},body:"{"});
    assert.equal(invalidJson.status,400);
  } finally {
    aliceSocket?.close(); bobSocket?.close();
    await new Promise<void>((resolve)=>io.close(()=>resolve()));
    db.close();
    await unlink(process.env.DATABASE_PATH!).catch(()=>{});
    await rm(process.env.MEDIA_PATH!,{recursive:true,force:true});
  }
});
