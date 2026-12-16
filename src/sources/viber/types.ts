/**
 * The shapes of viber_export.json, version 1, as ViberPC-Export writes it (see its
 * README). Optional fields are omitted in the file when absent, never empty or null.
 */

export interface ViberContact {
  name?: string;
  number?: string;
}

export interface ViberMedia {
  /** Relative to the export folder, e.g. "media/Name/2023-11-14_104_photo.jpg". */
  path?: string;
  status?: "original" | "thumbnail" | "missing";
  name?: string;
  durationMs?: number;
}

/**
 * What is known about a call. ViberPC-Export doesn't write any of it yet (its README
 * reserves `call` with `durationMs`, `video` and `missed`); it is read when present, so
 * an exporter that learns to write it needs no new ChatLens.
 */
export interface ViberCall {
  /** How long the two were connected, not how long it rang. */
  durationMs?: number;
  video?: boolean;
  missed?: boolean;
  /** Rang here too, and was answered on another of the owner's devices. */
  answeredElsewhere?: boolean;
  /**
   * Whether the other party rang the owner. A call's `outgoing` is something else: the
   * side of the chat Viber shows it on (an incoming call answered on another device is on
   * the owner's side), so who rang is never worked out from it.
   */
  incoming?: boolean;
}

export interface ViberMessage {
  id: number;
  /** Epoch milliseconds. */
  timestamp: number;
  /** Not on calls. */
  authorId?: number;
  /** Not on calls, whose direction the exporter doesn't know yet. */
  outgoing?: boolean;
  /** Calls only: the other party. */
  peerId?: number;
  kind: string;
  text?: string;
  caption?: string;
  link?: { url?: string; title?: string };
  media?: ViberMedia;
  sticker?: { id?: number; path?: string };
  replyTo?: { text?: string; messageId?: number };
  edited?: boolean;
  forwarded?: boolean;
  /** Counts by Viber reaction ID; `self` is the owner's own reaction (an ID or an emoji). */
  reactions?: { others?: Record<string, number>; self?: string };
  location?: { lat?: number; lon?: number };
  contact?: ViberContact;
  /** Calls only, and not written yet (see ViberCall). */
  call?: ViberCall;
}

/** Viber's own reaction records (1:1 chats), kept apart from the messages. */
export interface ViberReactionEvent {
  id: number;
  timestamp: number;
  authorId?: number;
  outgoing?: boolean;
  /** The message reacted to, when it is in the export. */
  targetId?: number;
  /** Viber's reaction ID, or none when the reaction was taken back. */
  reaction?: string;
  removed?: boolean;
}

export interface ViberChat {
  id: number;
  title?: string;
  type?: "direct" | "group" | "community";
  /** The other participants (not the owner). */
  memberIds?: number[];
  /** Oldest first. */
  messages: ViberMessage[];
  reactionEvents?: ViberReactionEvent[];
}

export interface ViberExport {
  format: string;
  version: number;
  exportedAt?: string;
  self?: { contactIds?: number[]; name?: string; number?: string };
  contacts?: Record<string, ViberContact>;
  chats: ViberChat[];
}

/**
 * A Viber message as ChatLens keeps it in a conversation: the exporter's message with its
 * IDs as text (as every source's are) and the people's names looked up.
 */
export interface ViberMsg {
  id: string;
  /** Epoch milliseconds. */
  timestamp: number;
  kind: string;
  /** Who it is from: "viber:self" for the owner, "viber:<contact>", or for a call its peer. */
  from: string;
  /** The author's name, null for the owner and for events. */
  authorName: string | null;
  outgoing: boolean;
  /** Calls only: the other party's name. */
  peerName?: string | null;
  text?: string;
  caption?: string;
  link?: { url?: string; title?: string };
  media?: ViberMedia;
  sticker?: { id?: number; path?: string };
  /** `author` is known when the quoted message is in the chat. */
  replyTo?: { text?: string; messageId?: string; author?: string };
  edited?: boolean;
  forwarded?: boolean;
  location?: { lat?: number; lon?: number };
  contact?: ViberContact;
  /**
   * Calls only: what the export says about the call. `outgoing` is the export's own
   * `outgoing` (whose side of the chat Viber shows the call on), absent when it has none.
   */
  call?: ViberCall & { outgoing?: boolean };
}
