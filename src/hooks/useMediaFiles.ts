import { useMemo } from "react";
import type { MediaFiles } from "../model/chat";
import { getStoreForArchive } from "../storage";
import { useMessageStore } from "../store/messageStore";

/** The attachments of the archive on screen, if it has any. */
export function useMediaFiles(): MediaFiles | undefined {
  const archiveId = useMessageStore((state) => state.archiveId);
  // Asked again when the archive is read again: an import may have brought it more files
  const revision = useMessageStore((state) => state.archiveRevision);
  return useMemo(
    () => (archiveId ? getStoreForArchive(archiveId).media(archiveId) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revision is the reason to ask again
    [archiveId, revision],
  );
}
