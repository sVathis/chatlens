import { ActionIcon, Alert, Button, Group, Loader, NativeSelect, Stack, Text, Tooltip } from "@mantine/core";
import { IconAlertCircle, IconBooks } from "@tabler/icons-react";
import { archiveLabel, useLibraryBusy, useLibraryStore } from "../../store/libraryStore";
import { useMessageStore } from "../../store/messageStore";

/** The name of the archive last asked for, for a message about it. */
function useAskedLabel(): string {
  const asked = useMessageStore((state) => state.archiveAsked);
  const archive = useLibraryStore((state) => state.archives.find((a) => a.id === asked));
  return archive ? archiveLabel(archive) : "the archive";
}

/** Asks again for the archive that couldn't be opened. */
function retryArchive() {
  const { archiveAsked, openArchive } = useMessageStore.getState();
  if (archiveAsked) void openArchive(archiveAsked);
}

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
          <Button
            size="xs"
            variant="light"
            color="red"
            // The list of archives again, or just the archive that failed
            onClick={() => (status === "failed" ? void start() : retryArchive())}
          >
            Try again
          </Button>
        </Stack>
      </Alert>
    );
  }

  if (archives.length === 0) {
    return (
      <Alert icon={<IconBooks size={16} />} color="blue" title="The library is empty" data-library-empty>
        <Stack gap="xs" align="flex-start">
          <Text size="sm">
            This server has no archives yet. Open the library to import an export from the
            server's folders. An export opened here instead is shown as usual, but it is not
            added to the library.
          </Text>
          <Button size="xs" variant="light" onClick={() => useLibraryStore.getState().openScreen()}>
            Open the library
          </Button>
        </Stack>
      </Alert>
    );
  }

  return null;
}

/**
 * Says what became of asking for another archive while one is on screen: it is on its
 * way, or it couldn't be opened. The archive on screen stays until the other one is
 * there, so without this a failed switch would look like nothing happened.
 */
export function ArchiveSwitchNotice() {
  const archiveOpening = useMessageStore((state) => state.archiveOpening);
  const archiveError = useMessageStore((state) => state.archiveError);
  const label = useAskedLabel();

  if (archiveOpening) {
    return (
      <Alert color="blue" variant="light" radius={0} style={{ flexShrink: 0 }} data-archive-opening>
        <Group gap="sm">
          <Loader size="xs" />
          <Text size="sm">Opening {label}…</Text>
        </Group>
      </Alert>
    );
  }

  if (!archiveError) return null;
  return (
    <Alert
      icon={<IconAlertCircle size={16} />}
      color="red"
      variant="light"
      radius={0}
      title={`Couldn't open ${label}`}
      withCloseButton
      onClose={() => useMessageStore.setState({ archiveError: null })}
      style={{ flexShrink: 0 }}
      data-archive-error
    >
      <Stack gap="xs" align="flex-start">
        <Text size="sm">{archiveError} The archive you were looking at is still shown.</Text>
        <Button size="xs" variant="light" color="red" onClick={retryArchive}>
          Try again
        </Button>
      </Stack>
    </Alert>
  );
}

/** Opens the Library screen (importing and removing archives). Only there with a server. */
export function LibraryButton() {
  const available = useLibraryStore((state) => state.available);
  const openScreen = useLibraryStore((state) => state.openScreen);
  if (!available) return null;
  return (
    <Tooltip label="Library">
      <ActionIcon variant="subtle" size="lg" aria-label="Library" data-library-button onClick={openScreen}>
        <IconBooks size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

/** Chooses which of the library's archives is on screen, when there is a choice to make. */
export function ArchivePicker() {
  const available = useLibraryStore((state) => state.available);
  const archives = useLibraryStore((state) => state.archives);
  const chooseArchive = useLibraryStore((state) => state.chooseArchive);
  const archiveId = useMessageStore((state) => state.archiveId);
  const archiveOpening = useMessageStore((state) => state.archiveOpening);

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
      // Shows the archive on screen: a choice takes effect when its archive has opened
      value={inLibrary ? archiveId! : ""}
      disabled={archiveOpening}
      onChange={(event) => {
        if (event.currentTarget.value) void chooseArchive(event.currentTarget.value);
      }}
      data={[
        ...(inLibrary ? [] : [{ value: "", label: "Choose an archive…" }]),
        ...archives.map((archive) => ({ value: archive.id, label: archiveLabel(archive) })),
      ]}
    />
  );
}
