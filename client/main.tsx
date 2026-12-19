import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { io } from "socket.io-client";
import type { Conversation, Message, Sponsor, User } from "../server/types.ts";
import "./style.css";
const socket = io({ autoConnect: false, transports: ["websocket"] });
async function api<T = any>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const r = await fetch(url, {
    ...options,
    credentials: "same-origin",
    headers: {
      ...(options.body instanceof FormData
        ? {}
        : { "Content-Type": "application/json" }),
      ...options.headers,
    },
  });
  if (!r.ok) {
    const d = await r.json().catch(() => ({}));
    throw new Error(d.error ?? `Request failed (${r.status})`);
  }
  return r.status === 204 ? (undefined as T) : r.json();
}
const initials = (s: string) =>
  s
    .split(/\s+/)
    .map((x) => x[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
function App() {
  const [user, setUser] = useState<User | null>(null),
    [authMode, setAuthMode] = useState<"login" | "register">("login"),
    [authError, setAuthError] = useState(""),
    [busy, setBusy] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]),
    [active, setActive] = useState<Conversation | null>(null),
    [messages, setMessages] = useState<Message[]>([]),
    [draft, setDraft] = useState(""),
    [notice, setNotice] = useState(""),
    [connected, setConnected] = useState(false),
    [typing, setTyping] = useState(""),
    [search, setSearch] = useState(""),
    [results, setResults] = useState<Message[]>([]),
    [blockedIds, setBlockedIds] = useState<string[]>([]),
    [readReceipts, setReadReceipts] = useState<Array<{conversationId:string;userId:string;at:string}>>([]),
    [blockedUsers, setBlockedUsers] = useState<User[]>([]),
    [userQuery, setUserQuery] = useState(""),
    [userResults, setUserResults] = useState<User[]>([]),
    [selectedMembers, setSelectedMembers] = useState<User[]>([]),
    [directMember, setDirectMember] = useState<User | null>(null),
    [sponsor, setSponsor] = useState<Sponsor | null>(null),
    [showCreate, setShowCreate] = useState(false),
    [profileOpen, setProfileOpen] = useState(false),
    [profileName, setProfileName] = useState(""),
    [profileBio, setProfileBio] = useState(""),
    [attachment, setAttachment] = useState<string | null>(null),
    [olderCursor, setOlderCursor] = useState<string | undefined>();
  const scroll = useRef<HTMLDivElement>(null),
    file = useRef<HTMLInputElement>(null),
    activeRef = useRef<string | null>(null),
    userRef = useRef<User | null>(null),
    blockedRef = useRef<string[]>([]);
  blockedRef.current = blockedIds;
  const ordered = useMemo(() => messages, [messages]);
  const visibleMessages = useMemo(() => ordered.filter((m)=>!blockedIds.includes(m.senderId)),[ordered,blockedIds]);
  async function boot() {
    try {
      const d = await api<{ user: User }>("/api/me");
      setUser(d.user);
      userRef.current = d.user;
      setProfileName(d.user.displayName);
      setProfileBio(d.user.bio);
      const cs = await api<{ conversations: Conversation[] }>(
        "/api/conversations",
      );
      setConversations(cs.conversations);
      const blocks = await api<{userIds:string[];users?:User[]}>('/api/blocks');
      setBlockedIds(blocks.userIds);
      setBlockedUsers(blocks.users ?? []);
      const ad = await api<{sponsor:Sponsor|null}>('/api/sponsor');
      setSponsor(ad.sponsor);
      socket.connect();
    } catch {
      setUser(null);
      userRef.current = null;
    }
  }
  useEffect(() => {
    void boot();
    const onConnect = () => setConnected(true),
      onDisconnect = () => setConnected(false),
      onBoot = (d: { user: User; conversations: Conversation[] }) => {
        setUser(d.user);
        userRef.current = d.user;
        setConversations(d.conversations);
        const first =
          d.conversations.find((c) => c.id === activeRef.current) ??
          d.conversations[0];
        if (first) select(first);
      },
      onUserUpdated = (updated:User) => { setUser(updated); userRef.current=updated; },
      onHistory = (d: { conversationId: string; messages: Message[] }) => {
        if (d.conversationId === activeRef.current) {
          setMessages(d.messages);
          setOlderCursor(
            d.messages[0]
              ? `${d.messages[0].createdAt}|${d.messages[0].id}`
              : undefined,
          );
          setTimeout(() => {
            if (scroll.current)
              scroll.current.scrollTop = scroll.current.scrollHeight;
          }, 0);
        }
      },
      onMessage = (m: Message) => {
        if (m.conversationId === activeRef.current) {
          setMessages((old) =>
            old.some((x) => x.id === m.id) ? old : [...old, m],
          );
          setTimeout(() => {
            if (scroll.current)
              scroll.current.scrollTop = scroll.current.scrollHeight;
          }, 0);
          socket.emit("read", m.conversationId);
        }
      },
      onEdited = (m: Message) =>
        setMessages((old) => old.map((x) => (x.id === m.id ? m : x))),
      onDeleted = ({ id }: { id: string }) =>
        setMessages((old) => old.filter((x) => x.id !== id)),
      onReactions = ({
        id,
        reactions,
      }: {
        id: string;
        reactions: Message["reactions"];
      }) =>
        setMessages((old) =>
          old.map((m) => (m.id === id ? { ...m, reactions } : m)),
        ),
      onNotice = (s: string) => setNotice(s),
      onConversation = (c:Conversation) => {
        setConversations((old)=>old.some((x)=>x.id===c.id)?old:[...old,c]);
        socket.emit("join",c.id);
      },
      onBlocked = (d:{userId:string}) => {
        setBlockedIds((old)=>old.includes(d.userId)?old:[...old,d.userId]);
      },
      onUnblocked = (d:{userId:string}) => {
        setBlockedIds((old)=>old.filter((id)=>id!==d.userId));
        setBlockedUsers((old)=>old.filter((u)=>u.id!==d.userId));
      },
      onRead = (r: {conversationId:string;userId:string;at:string}) =>
        setReadReceipts((old) => [...old.filter((x) => x.conversationId !== r.conversationId || x.userId !== r.userId), r]),
      onTyping = (d: {
        conversationId: string;
        user: { id: string; displayName: string };
      }) => {
        if (
          d.conversationId === activeRef.current &&
          d.user.id !== userRef.current?.id && !blockedRef.current.includes(d.user.id)
        ) {
          setTyping(d.user.displayName);
          setTimeout(() => setTyping(""), 1800);
        }
      };
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("bootstrap", onBoot);
    socket.on("conversation:created", onConversation);
    socket.on("user:updated", onUserUpdated);
    socket.on("user:blocked", onBlocked);
    socket.on("user:unblocked", onUnblocked);
    socket.on("history", onHistory);
    socket.on("message", onMessage);
    socket.on("message:edited", onEdited);
    socket.on("message:deleted", onDeleted);
    socket.on("message:reactions", onReactions);
    socket.on("read", onRead);
    socket.on("notice", onNotice);
    socket.on("typing", onTyping);
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("bootstrap", onBoot);
      socket.off("conversation:created", onConversation);
      socket.off("user:updated", onUserUpdated);
      socket.off("user:blocked", onBlocked);
      socket.off("user:unblocked", onUnblocked);
      socket.off("history", onHistory);
      socket.off("message", onMessage);
      socket.off("message:edited", onEdited);
      socket.off("message:deleted", onDeleted);
      socket.off("message:reactions", onReactions);
      socket.off("read", onRead);
      socket.off("notice", onNotice);
      socket.off("typing", onTyping);
      socket.disconnect();
    };
  }, []);
  function select(c: Conversation) {
    activeRef.current = c.id;
    setActive(c);
    setMessages([]);
    setOlderCursor(undefined);
    setNotice("");
    if (socket.connected) socket.emit("join", c.id);
    if (socket.connected) socket.emit("read", c.id);
    void api(`/api/conversations/${c.id}/read`, { method: "POST" }).catch(
      () => {},
    );
  }
  async function submitAuth(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setAuthError("");
    const fd = new FormData(e.currentTarget);
    try {
      const d = await api<{ user: User }>(`/api/auth/${authMode}`, {
        method: "POST",
        body: JSON.stringify({
          username: fd.get("username"),
          displayName: fd.get("displayName"),
          password: fd.get("password"),
        }),
      });
      setUser(d.user);
      await boot();
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    socket.disconnect();
    setUser(null);
    userRef.current = null;
    activeRef.current = null;
    setActive(null);
    setMessages([]);
  }
  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!active || !socket.connected || (!draft.trim() && !attachment)) return;
    const submittedText = draft.trim(), submittedMedia = attachment;
    socket.emit("send", {
      conversationId: active.id,
      text: submittedText,
      mediaId: submittedMedia ?? undefined,
    }, (result: {ok:boolean;error?:string}) => {
      if (!result?.ok) {
        setNotice(result?.error ?? "Message could not be sent.");
        setDraft((current) => current || submittedText);
        setAttachment((current) => current ?? submittedMedia);
      }
    });
    setDraft("");
    setAttachment(null);
    setNotice("");
  }
  async function upload(f?: File) {
    if (!f) return;
    setNotice("");
    try {
      const d = await api<{ mediaId: string }>("/api/media", {
        method: "POST",
        headers: { "Content-Type": f.type },
        body: f,
      });
      setAttachment(d.mediaId);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  async function older() {
    if (!active || !olderCursor) return;
    const oldHeight = scroll.current?.scrollHeight ?? 0;
    const d = await api<{ messages: Message[] }>(
      `/api/conversations/${active.id}/messages?before=${encodeURIComponent(olderCursor)}`,
    );
    if (d.messages.length) {
      setMessages((m) => [...d.messages, ...m]);
      setOlderCursor(`${d.messages[0].createdAt}|${d.messages[0].id}`);
      requestAnimationFrame(() => {
        if (scroll.current)
          scroll.current.scrollTop = scroll.current.scrollHeight - oldHeight;
      });
    } else setOlderCursor(undefined);
  }
  async function searchUsers(query: string) {
    setUserQuery(query);
    const q = query.trim().toLowerCase();
    if (q.length < 2) {
      setUserResults([]);
      return;
    }
    try {
      const d = await api<{ users: User[] }>(
        `/api/users?q=${encodeURIComponent(q)}`,
      );
      setUserResults(d.users);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  function closeCreate() {
    setShowCreate(false);
    setUserQuery("");
    setUserResults([]);
    setSelectedMembers([]);
    setDirectMember(null);
  }
  async function createConversation(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const d = await api<{ conversation: Conversation }>(
        "/api/conversations",
        {
          method: "POST",
          body: JSON.stringify({
            name: fd.get("name"),
            memberIds: selectedMembers.map((u) => u.id),
            kind: "group",
          }),
        },
      );
      const cs = await api<{ conversations: Conversation[] }>(
        "/api/conversations",
      );
      setConversations(cs.conversations);
      select(d.conversation);
      closeCreate();
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  async function startDirect(e:React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!directMember) return;
    try {
      const d=await api<{conversation:Conversation}>("/api/conversations",{method:"POST",body:JSON.stringify({kind:"direct",memberIds:[directMember.id]})});
      setConversations((old)=>old.some((c)=>c.id===d.conversation.id)?old:[...old,d.conversation]);
      select(d.conversation);closeCreate();
    } catch(e) { setNotice((e as Error).message); }
  }
  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    try {
      const d = await api<{ user: User }>("/api/me", {
        method: "PATCH",
        body: JSON.stringify({ displayName: profileName, bio: profileBio }),
      });
      setUser(d.user);
      setProfileOpen(false);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  async function runSearch(e: React.FormEvent) {
    e.preventDefault();
    try {
      const d = await api<{ messages: Message[] }>(
        `/api/search?q=${encodeURIComponent(search)}`,
      );
      setResults(d.messages);
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  if (!user)
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand-mark">r</div>
          <p className="eyebrow">YOUR PEOPLE, IN ONE PLACE</p>
          <h1>Make room for conversation.</h1>
          <p className="muted">A quieter, more thoughtful way to stay close.</p>
          <form onSubmit={submitAuth} className="auth-form">
            {authMode === "register" && (
              <label>
                Display name
                <input
                  name="displayName"
                  autoComplete="name"
                  maxLength={48}
                  required
                />
              </label>
            )}
            <label>
              Username
              <input
                name="username"
                autoComplete="username"
                minLength={3}
                maxLength={24}
                required
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete={
                  authMode === "login" ? "current-password" : "new-password"
                }
                minLength={12}
                maxLength={128}
                required
              />
            </label>
            {authError && <p className="error">{authError}</p>}
            <button className="primary full" disabled={busy}>
              {busy
                ? "One moment…"
                : authMode === "login"
                  ? "Sign in"
                  : "Create account"}
            </button>
          </form>
          <button
            className="text-button"
            onClick={() =>
              setAuthMode(authMode === "login" ? "register" : "login")
            }
          >
            {authMode === "login"
              ? "New to Relay? Create an account"
              : "Already have an account? Sign in"}
          </button>
          <p className="tiny muted">
            Passwords must be at least 12 characters.
          </p>
        </section>
      </main>
    );
  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div className="brand-mark small">r</div>
          <span>relay</span>
          <button
            className="icon-btn"
            aria-label="New conversation"
            onClick={() => {
              setShowCreate(true);
              setUserQuery("");
              setUserResults([]);
              setSelectedMembers([]);
              setDirectMember(null);
            }}
          >
            ＋
          </button>
        </div>
        <div className="workspace-label">YOUR SPACE</div>
        <nav className="conversation-list" aria-label="Conversations">
          {conversations.map((c) => (
            <button
              className={`conversation-item ${active?.id === c.id ? "selected" : ""}`}
              key={c.id}
              onClick={() => select(c)}
            >
              <span className="channel-icon">
                {c.kind === "group" ? "#" : "◦"}
              </span>
              <span>{c.name}</span>
            </button>
          ))}
        </nav>
        {sponsor && <div className="sidebar-promo">
          <span className="sponsored">SPONSORED</span>
          <b>{sponsor.title}</b>
          <span>{sponsor.text}</span>
          <a href={sponsor.url} target="_blank" rel="noopener noreferrer sponsored">Learn more ↗</a>
        </div>}
        <button className="profile-button" onClick={() => setProfileOpen(true)}>
          <span className="avatar">{initials(user.displayName)}</span>
          <span className="profile-name">
            <b>{user.displayName}</b>
            <small>@{user.username}</small>
          </span>
          <span className={`presence ${connected ? "online" : ""}`} />
        </button>
      </aside>
      <section className="chat-panel">
        <header className="chat-header">
          <div>
            <div className="workspace-label">CONVERSATION</div>
            <h1>
              <span className="channel-icon">#</span>
              {active?.name ?? "Choose a conversation"}
            </h1>
          </div>
          <div className="header-actions">
            <form className="search-form" onSubmit={runSearch}>
              <input
                aria-label="Search messages"
                placeholder="Search messages"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button aria-label="Search">⌕</button>
            </form>
            <button
              className="connection"
              title={connected ? "Connected" : "Reconnecting"}
            >
              <span className={`presence ${connected ? "online" : ""}`} />
              {connected ? "Live" : "Reconnecting"}
            </button>
          </div>
        </header>
        {results.length > 0 && (
          <div className="search-results">
            <div className="results-title">
              <b>Search results</b>
              <button className="text-button" onClick={() => setResults([])}>
                Clear
              </button>
            </div>
            {results.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  const c = conversations.find(
                    (x) => x.id === m.conversationId,
                  );
                  if (c) select(c);
                  setResults([]);
                }}
              >
                <b>{m.displayName}</b> · {m.text}
              </button>
            ))}
          </div>
        )}
        <div className="messages" ref={scroll}>
          {active && olderCursor && (
            <button className="load-older" onClick={() => void older()}>
              Load earlier messages
            </button>
          )}
          {visibleMessages.length === 0 ? (
            <div className="empty-state">
              <div className="empty-illustration">✳</div>
              <h2>{ordered.length ? "Nothing to show" : "A fresh start"}</h2>
              <p>{ordered.length ? "Messages from blocked accounts are hidden." : <>This is the beginning of <b>{active?.name}</b>. Say hello when you’re ready.</>}</p>
            </div>
          ) : (
            visibleMessages.map((m) => (
              <article className="message" key={m.id}>
                <div className="avatar message-avatar">
                  {initials(m.displayName)}
                </div>
                <div className="message-body">
                  <div className="message-meta">
                    <b>{m.displayName}</b>
                    <span>@{m.username}</span>
                    <time>
                      {new Date(m.createdAt).toLocaleTimeString([], {
                        hour: "numeric",
                        minute: "2-digit",
                      })}
                      {m.editedAt ? " · edited" : ""}
                    </time>
                  </div>
                  {m.replyTo && <div className="reply-ref">↳ Reply</div>}
                  {m.text && <p>{m.text}</p>}
                  {m.mediaId && (
                    <img
                      className="attachment"
                      src={`/api/media/${m.mediaId}`}
                      alt="Shared image"
                      loading="lazy"
                    />
                  )}
                  <div className="message-tools">
                    {["👍", "❤️", "😂"].map((emoji) => (
                      <button
                        key={emoji}
                        className="reaction"
                        onClick={() =>
                          socket.emit("react", { id: m.id, emoji })
                        }
                      >
                        {emoji}
                        {(m.reactions[emoji]?.length ?? 0) > 0 &&
                          ` ${m.reactions[emoji].length}`}
                      </button>
                    ))}
                    <button
                      className="reaction"
                      onClick={() => {
                        setDraft(`@${m.username} `);
                        document.getElementById("composer")?.focus();
                      }}
                    >
                      Reply
                    </button>
                    {m.senderId === user.id && (
                      <>
                        <button
                          className="reaction"
                          onClick={() => {
                            const text = prompt("Edit your message", m.text);
                            if (text !== null)
                              socket.emit("edit", { id: m.id, text });
                          }}
                        >
                          Edit
                        </button>
                        <button
                          className="reaction"
                          onClick={() => {
                            if (confirm("Delete this message?"))
                              socket.emit("delete", m.id);
                          }}
                        >
                          Delete
                        </button>
                      </>
                    )}
                    <button
                      className="reaction"
                      onClick={() =>
                        void api("/api/reports", {
                          method: "POST",
                          body: JSON.stringify({
                            messageId: m.id,
                            reason:
                              prompt("Why are you reporting this message?") ??
                              "",
                          }),
                        })
                          .then(() => setNotice("Report received. Thank you."))
                          .catch((e) => setNotice((e as Error).message))
                      }
                    >
                      Report
                    </button>
                    {m.senderId !== user.id && !blockedIds.includes(m.senderId) && <button className="reaction" onClick={()=>void api(`/api/users/${m.senderId}/block`,{method:"POST"}).then(()=>{setBlockedUsers((old)=>old.some((u)=>u.id===m.senderId)?old:[...old,{id:m.senderId,username:m.username,displayName:m.displayName,bio:"",createdAt:m.createdAt}]);setNotice(`You blocked @${m.username}. Their messages are hidden for you.`);}).catch((e)=>setNotice((e as Error).message))}>Block</button>}
                  </div>
                  {m.senderId === user.id && readReceipts.some((r) => r.conversationId === m.conversationId && r.userId !== user.id && r.at >= m.createdAt) && <small className="read-state">Seen</small>}
                </div>
              </article>
            ))
          )}
        </div>
        <div className="composer-wrap">
          {typing && (
            <div className="typing-indicator">
              {typing} is typing<span> ···</span>
            </div>
          )}
          {attachment && (
            <div className="attachment-pending">
              Image ready to send{" "}
              <button
                className="text-button"
                onClick={() => setAttachment(null)}
              >
                Remove
              </button>
            </div>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          <form className="composer" onSubmit={send}>
            <button
              type="button"
              className="attach-btn"
              aria-label="Attach image"
              onClick={() => file.current?.click()}
            >
              ＋
            </button>
            <input
              ref={file}
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              hidden
              onChange={(e) => void upload(e.target.files?.[0])}
            />
            <textarea
              id="composer"
              value={draft}
              maxLength={2000}
              placeholder={
                active
                  ? `Message ${active.name}`
                  : "Choose a conversation to start"
              }
              disabled={!active || !connected}
              rows={1}
              onChange={(e) => {
                setDraft(e.target.value);
                if (active) socket.emit("typing", active.id);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send(e);
                }
              }}
            />
            <span className="char-count">{draft.length}/2000</span>
            <button
              className="send-btn"
              disabled={!connected || !active || (!draft.trim() && !attachment)}
            >
              Send <span>↗</span>
            </button>
          </form>
          <p className="composer-hint">
            Enter to send <span>·</span> Shift + Enter for a new line
          </p>
        </div>
      </section>
      {showCreate && (
        <div className="modal-backdrop" onClick={closeCreate}>
          <section className="modal" onClick={(e) => e.stopPropagation()}>
            <button
              className="modal-close"
              onClick={closeCreate}
            >
              ×
            </button>
            <p className="eyebrow">BRING PEOPLE TOGETHER</p>
            <h2>New conversation</h2>
            <label>
              Find people by username
              <input
                value={userQuery}
                onChange={(e) => void searchUsers(e.target.value)}
                placeholder="e.g. alex"
                autoComplete="off"
                maxLength={24}
              />
            </label>
            {userResults.length > 0 && (
              <div className="user-search-results">
                {userResults.map((u) => (
                  <div className="user-search-row" key={u.id}>
                    <span>
                      {u.displayName} (@{u.username})
                    </span>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setDirectMember(u)}
                    >
                      Direct
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        setSelectedMembers((old) =>
                          old.some((x) => x.id === u.id) ? old : [...old, u],
                        )
                      }
                    >
                      Add
                    </button>
                  </div>
                ))}
              </div>
            )}
            <form onSubmit={startDirect} className="direct-form">
              <p className="muted">
                {directMember
                  ? `Direct chat with ${directMember.displayName} (@${directMember.username})`
                  : "Search a username, then choose Direct."}
              </p>
              <button className="secondary full" disabled={!directMember}>
                Start direct chat
              </button>
            </form>
            <div className="modal-divider">OR CREATE A GROUP</div>
            <form onSubmit={createConversation}>
              <label>
                Name
                <input
                  name="name"
                  maxLength={64}
                  required
                  placeholder="e.g. Weekend plans"
                />
              </label>
              {selectedMembers.length > 0 && (
                <div className="selected-members">
                  {selectedMembers.map((u) => (
                    <button
                      type="button"
                      className="text-button"
                      key={u.id}
                      onClick={() =>
                        setSelectedMembers((old) =>
                          old.filter((x) => x.id !== u.id),
                        )
                      }
                    >
                      @{u.username} ×
                    </button>
                  ))}
                </div>
              )}
              <small className="muted">
                Search a username and choose Add to invite people.
              </small>
              <button className="primary full">Create conversation</button>
            </form>
          </section>
        </div>
      )}
      {profileOpen && (
        <div className="modal-backdrop" onClick={() => setProfileOpen(false)}>
          <section className="modal" onClick={(e) => e.stopPropagation()}>
            <button
              className="modal-close"
              onClick={() => setProfileOpen(false)}
            >
              ×
            </button>
            <p className="eyebrow">YOUR PROFILE</p>
            <h2>Make it yours.</h2>
            <form onSubmit={saveProfile}>
              <label>
                Display name
                <input
                  value={profileName}
                  maxLength={48}
                  onChange={(e) => setProfileName(e.target.value)}
                  required
                />
              </label>
              <label>
                About you
                <textarea
                  value={profileBio}
                  maxLength={240}
                  rows={3}
                  onChange={(e) => setProfileBio(e.target.value)}
                />
              </label>
              <button className="primary full">Save profile</button>
            </form>
            <div className="plan-card">
              <div>
                <span className="eyebrow">RELAY PLUS</span>
                <b>A little extra room.</b>
                <small>
                  Larger uploads, more storage, custom themes and advanced
                  search.
                </small>
              </div>
              <button
                className="secondary"
                onClick={() =>
                  void api("/api/subscription/checkout", {
                    method: "POST",
                  }).catch((e) => setNotice((e as Error).message))
                }
              >
                Explore plans
              </button>
            </div>
            {blockedIds.length > 0 && <div className="blocked-list"><b>Blocked accounts</b>{blockedIds.map((id)=>{const blocked=blockedUsers.find((u)=>u.id===id);return <div className="blocked-row" key={id}><span>{blocked?.displayName??"Relay member"}</span><button className="text-button" onClick={()=>void api(`/api/users/${id}/block`,{method:"DELETE"})}>Unblock</button></div>;})}</div>}
            <button
              className="text-button logout"
              onClick={() => void logout()}
            >
              Sign out
            </button>
          </section>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
