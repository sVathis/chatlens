import type { Reaction } from "../model/chat";

/** What the viewer renders. Every source's adapter produces these (see src/sources/). */
export interface ProcessedMessage {
  id: string;
  displayName: string | null;
  timestamp: string;
  /** HTML, sanitized by processForDisplay before it reaches any renderer. */
  content: string;
  type: "text" | "system" | "call" | "notice" | "media";
  from: string;
  isOwner: boolean;
  originalMessageType: string;
  mediaUrl?: string;
  /** Original message IDs folded into this displayed message (translation pairs, edit records). */
  mergedIds?: string[];
  /** Emoji sent in reaction to this message (see ChatConversation.reactions). */
  reactions?: Reaction[];

  // What some sources' messages carry beyond text. Text in these is plain (the renderer
  // escapes it); `caption` is HTML, sanitized by processForDisplay like `content`.

  /** Text shown under a media message. */
  caption?: string;
  /**
   * The message this one replies to. `messageId` is set when it is in the conversation,
   * and `author` (plain text) when the source knows who wrote it.
   */
  quote?: {
    text: string;
    messageId?: string;
    author?: string;
    /** ISO time of the quoted message, when the source gives it. */
    timestamp?: string;
  };
  /** A voice message or a file, whose content is the file under `key` in the export. */
  attachment?: { kind: "audio" | "file"; key?: string; name?: string; durationMs?: number };
  /** A link with a preview. Only http and https URLs are kept. */
  link?: { url: string; title?: string };
  location?: { lat: number; lon: number };
  contactCard?: { name?: string; number?: string };
  edited?: boolean;
  /**
   * Each edit of the message that the source recorded, oldest first: when it was made
   * and what the message then said (plain text). The last is what `content` shows.
   * Their records' IDs are in `mergedIds`.
   */
  edits?: { timestamp: string; text: string }[];
  forwarded?: boolean;
  /**
   * What the source knows about a call beyond its text. With `sided`, `isOwner` says
   * whose side of the chat the call belongs on; without it the source doesn't know.
   * `missed` is a call the owner missed, shown in red: not one answered on another device,
   * nor one the owner made that nobody answered.
   */
  call?: { direction?: "incoming" | "outgoing"; video?: boolean; missed?: boolean; sided?: boolean };
  /** A sticker: its image is shown without a bubble around it. */
  sticker?: boolean;
}

export interface MediaMetadata {
  expiry_date: string;
  filename: string;
  contents: {
    [key: string]: {
      type: string;
    };
  };
}

export interface MediaItem {
  id: string;
  mediaId: string;
  timestamp: string;
  displayName: string | null;
  isOwner: boolean;
}
