import type { MediaFile } from "../model/chat";

/**
 * A URL that shows or downloads an attachment. For an uploaded file it is an object URL,
 * which the caller must revoke; revoking the URL of a remote file does nothing, so
 * callers can treat both alike.
 */
export function openMediaUrl(file: MediaFile): string {
  return file instanceof Blob ? URL.createObjectURL(file) : file.url;
}
