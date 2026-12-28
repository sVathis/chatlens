import { useEffect } from "react";
import { useFindingsStore, type FindingMarks } from "../store/findingsStore";
import { useMessageStore } from "../store/messageStore";

/**
 * The findings of the conversation on screen, by message ID, for the message list to mark
 * messages from. Null while the marks are switched off (nothing is then asked of the
 * server), for an upload, and until they are read.
 */
export function useFindingMarks(): FindingMarks | null {
  const marksOn = useFindingsStore((state) => state.marksOn);
  const marks = useFindingsStore((state) => state.marks);
  const marksKey = useFindingsStore((state) => state.marksKey);
  const archiveId = useMessageStore((state) => state.archiveId);
  const conversationId = useMessageStore((state) => state.selectedConversationId);
  const revision = useMessageStore((state) => state.archiveRevision);

  useEffect(() => {
    if (marksOn && archiveId && conversationId) {
      void useFindingsStore.getState().loadMarks(archiveId, conversationId, revision);
    }
    // marksKey: asked again after what was read is let go of (the findings changed)
  }, [marksOn, archiveId, conversationId, revision, marksKey]);

  if (!marksOn || !archiveId || !conversationId) return null;
  // Only this conversation's: just after another is chosen the last one's are still held
  return marksKey === JSON.stringify([archiveId, conversationId, revision]) ? marks : null;
}
