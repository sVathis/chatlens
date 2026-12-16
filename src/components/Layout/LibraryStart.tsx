import { Alert, Button, Loader, NativeSelect, Stack, Text } from "@mantine/core";
import { IconAlertCircle, IconBooks } from "@tabler/icons-react";
import { archiveLabel, useLibraryBusy, useLibraryStore } from "../../store/libraryStore";
import { useMessageStore } from "../../store/messageStore";

/**
 * What the server's library has to say while it has nothing on screen: it is being read,
 * it couldn't be, or it is empty. Renders nothing when there is no library or nothing to
 * say, and the upload screen stands as always.
 */
export function LibraryNotice() {
  const { available, status, archives, error, start } = useLibraryStore();
  const archiveError = useMessageStore((state) => state.archiveError);
  const busy = useLibraryBusy();

  if (!available) return null;

  if (busy) {
    return (
      <Stack align="center" gap="md" data-library-opening>
        <Loader size="sm" />
        <Text c="dimmed">Opening the library…</Text>
      </Stack>
    );
  }

  const failure = status === "failed" ? error : archiveError;
  if (failure) {
    return (
      <Alert icon={<IconAlertCircle size={16} />} color="red" title="Couldn't open the library">
        <Stack gap="xs" align="flex-start">
          <Text size="sm">{failure}</Text>
          <Button size="xs" variant="light" color="red" onClick={() => void start()}>
            Try again
          </Button>
        </Stack>
      </Alert>
    );
  }

  if (archives.length === 0) {
    return (
      <Alert icon={<IconBooks size={16} />} color="blue" title="The library is empty" data-library-empty>
        <Text size="sm">
          This server has no archives yet. An export opened here is shown as usual, but it is
          not added to the library.
        </Text>
      </Alert>
    );
  }

  return null;
}

/** Chooses which of the library's archives is on screen, when there is a choice to make. */
export function ArchivePicker() {
  const available = useLibraryStore((state) => state.available);
  const archives = useLibraryStore((state) => state.archives);
  const archiveId = useMessageStore((state) => state.archiveId);
  const openArchive = useMessageStore((state) => state.openArchive);

  // An upload on screen isn't one of the library's
  const inLibrary = archives.some((archive) => archive.id === archiveId);
  // With one archive, and that one on screen, there is nothing to choose
  if (!available || archives.length === 0 || (archives.length === 1 && inLibrary)) return null;

  return (
    <NativeSelect
      aria-label="Archive"
      data-archive-picker
      size="xs"
      mx="md"
      mt="sm"
      style={{ flexShrink: 0 }}
      value={inLibrary ? archiveId! : ""}
      onChange={(event) => {
        if (event.currentTarget.value) void openArchive(event.currentTarget.value);
      }}
      data={[
        ...(inLibrary ? [] : [{ value: "", label: "Choose an archive…" }]),
        ...archives.map((archive) => ({ value: archive.id, label: archiveLabel(archive) })),
      ]}
    />
  );
}
