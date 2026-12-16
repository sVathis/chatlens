import { MAX_AVATAR_BYTES, SESSION_AVATAR_PREFIX } from "../src/model/chat";
import type { Library } from "./library";

/**
 * Pictures the user chose for people and chats, kept in the library so every browser that
 * opens it shows them. They are keyed by avatar key (see ChatPerson.avatarKey): a key
 * names the same person in any archive, so removing an archive leaves its people's
 * pictures alone.
 */

/** No avatar key comes near this; a longer one isn't one. */
const MAX_KEY_LENGTH = 512;

/**
 * What kind of picture some bytes say they are, by the signature a file of that kind
 * starts with. Only kinds a browser shows as a picture and nothing more: no SVG, which
 * can carry scripts, and nothing that merely claims a type in its request.
 *
 * This is a check of the signature, not of the picture: the rest of the file isn't
 * decoded, so a file can pass and still not display. That is by choice (decoding images
 * on the server would take an image library for little gain): what a stored file can do
 * is bounded by how it is served, as exactly this type, with `nosniff` and a sandbox CSP,
 * so a browser shows it as a picture or not at all. The app itself only sends files the
 * browser has decoded.
 */
export function pictureType(bytes: Uint8Array): string | null {
  const starts = (...signature: number[]) => signature.every((byte, i) => bytes[i] === byte);
  const ascii = (from: number, text: string) =>
    [...text].every((char, i) => bytes[from + i] === char.charCodeAt(0));

  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(4, "ftypavif") || ascii(4, "ftypavis")) return "image/avif";
  if (ascii(0, "BM")) return "image/bmp";
  return null;
}

/** Whether a key may have a picture stored under it. */
export function isStorableKey(key: string | null): key is string {
  return (
    key !== null &&
    key.length > 0 &&
    key.length <= MAX_KEY_LENGTH &&
    // Good only for the page that made it up: never kept, so it is never given to
    // someone else later (see SESSION_AVATAR_PREFIX)
    !key.startsWith(SESSION_AVATAR_PREFIX)
  );
}

export interface AvatarEntry {
  key: string;
  mime: string;
  size: number;
  updatedAt: string;
}

/** Every stored picture, without its bytes. */
export function listAvatars(library: Library): AvatarEntry[] {
  return (
    library.db
      .query("SELECT key, mime, length(bytes) AS size, updated_at FROM avatars ORDER BY key")
      .all() as { key: string; mime: string; size: number; updated_at: string }[]
  ).map((row) => ({ key: row.key, mime: row.mime, size: row.size, updatedAt: row.updated_at }));
}

export function readAvatar(
  library: Library,
  key: string,
): { mime: string; bytes: Uint8Array; updatedAt: string } | null {
  const row = library.db
    .query("SELECT mime, bytes, updated_at FROM avatars WHERE key = ?")
    .get(key) as { mime: string; bytes: Uint8Array; updated_at: string } | null;
  return row ? { mime: row.mime, bytes: row.bytes, updatedAt: row.updated_at } : null;
}

/** Why a picture wasn't stored, or the entry it was stored as. */
export type PutAvatarResult =
  | { stored: AvatarEntry }
  | { refused: "key" | "empty" | "too-large" | "not-a-picture" };

/** Stores a picture under a key, in place of the one there was. */
export function putAvatar(library: Library, key: string | null, bytes: Uint8Array): PutAvatarResult {
  if (!isStorableKey(key)) return { refused: "key" };
  if (bytes.length === 0) return { refused: "empty" };
  if (bytes.length > MAX_AVATAR_BYTES) return { refused: "too-large" };
  const mime = pictureType(bytes);
  if (!mime) return { refused: "not-a-picture" };

  const updatedAt = new Date().toISOString();
  library.db
    .query(
      `INSERT INTO avatars (key, mime, bytes, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET mime = excluded.mime, bytes = excluded.bytes, updated_at = excluded.updated_at`,
    )
    .run(key, mime, bytes, updatedAt);
  return { stored: { key, mime, size: bytes.length, updatedAt } };
}

/** Removes a key's picture. Removing one that isn't there is no error. */
export function removeAvatar(library: Library, key: string): void {
  library.db.query("DELETE FROM avatars WHERE key = ?").run(key);
}
