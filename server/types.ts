export interface User {
  id: string;
  username: string;
  displayName: string;
  bio: string;
  createdAt: string;
}
export interface Conversation {
  id: string;
  name: string;
  kind: "direct" | "group";
  createdAt: string;
  members: string[];
}
export interface Message {
  id: string;
  conversationId: string;
  senderId: string;
  username: string;
  displayName: string;
  text: string;
  createdAt: string;
  editedAt: string | null;
  replyTo: string | null;
  reactions: Record<string, string[]>;
  mediaId?: string | null;
  mediaType?: string | null;
}
export interface MessageInput {
  conversationId: string;
  text: string;
  replyTo?: string;
}
export interface Sponsor { title:string; text:string; url:string }
