import { useMemo } from "react";
import type { MediaFiles } from "../model/chat";
import { getArchiveStore } from "../storage";
import { useMessageStore } from "../store/messageStore";

/** The attachments of the archive on screen, if it has any. */
export function useMediaFiles(): MediaFiles | undefined {
  const archiveId = useMessageStore((state) => state.archiveId);
  return useMemo(
    () => (archiveId ? getArchiveStore().media(archiveId) : undefined),
    [archiveId],
  );
}
