import {
  Alert,
  Badge,
  Button,
  Divider,
  Group,
  Loader,
  Modal,
  Paper,
  Stack,
  Table,
  Text,
  Title,
} from "@mantine/core";
import { IconAlertCircle, IconRefresh } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import {
  getArchiveStore,
  type ArchiveDetails,
  type DetectedExport,
  type ImportCounts,
  type ImportPreview,
  type ImportResult,
  type LibraryOverview,
  type SourceFolder,
} from "../../storage";
import { archiveLabel, useLibraryStore } from "../../store/libraryStore";

const SOURCE_NAMES: Record<SourceFolder["source"], string> = {
  skype: "Skype",
  viber: "Viber",
  gmail: "Gmail",
};

const number = (value: number) => value.toLocaleString();
const plural = (value: number, one: string, many = `${one}s`) => `${number(value)} ${value === 1 ? one : many}`;

function when(iso: string): string {
  const date = new Date(iso);
  return iso && !Number.isNaN(date.getTime()) ? date.toLocaleString() : "unknown date";
}

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** What an import did (or would do) to the archive's messages, in words. */
function CountsLine({ counts }: { counts: ImportCounts }) {
  return (
    <Text size="sm" data-import-counts>
      {plural(counts.added, "new message")}, {number(counts.updated)} updated,{" "}
      {number(counts.unchanged)} unchanged
      {counts.keptMissing > 0 && (
        <>
          , {number(counts.keptMissing)} kept though no longer in the export
        </>
      )}
      {counts.conflicting > 0 && (
        <>
          , {number(counts.conflicting)} left as they are because the export gives them another time
        </>
      )}
      .
    </Text>
  );
}

/** Where the screen is in importing one export. */
type ImportStep =
  | { step: "previewing"; source: "skype" | "viber"; found: DetectedExport }
  | { step: "confirm"; preview: ImportPreview }
  | { step: "importing"; preview: ImportPreview }
  | { step: "done"; result: ImportResult }
  | { step: "failed"; message: string };

function ImportPanel({
  state,
  onConfirm,
  onClose,
  onOpen,
}: {
  state: ImportStep;
  onConfirm: (preview: ImportPreview, separate: boolean) => void;
  onClose: () => void;
  onOpen: (archiveId: string) => void;
}) {
  if (state.step === "previewing" || state.step === "importing") {
    return (
      <Paper withBorder p="md" data-import-busy={state.step}>
        <Group gap="sm">
          <Loader size="sm" />
          <Text size="sm">
            {state.step === "previewing"
              ? `Reading ${state.found.name}…`
              : "Importing… An export with many media files can take a while. Keep this page open."}
          </Text>
        </Group>
      </Paper>
    );
  }

  if (state.step === "failed") {
    return (
      <Alert icon={<IconAlertCircle size={16} />} color="red" title="The import didn't go through" data-import-failed>
        <Stack gap="xs" align="flex-start">
          <Text size="sm">{state.message}</Text>
          <Button size="xs" variant="light" color="red" onClick={onClose}>
            Close
          </Button>
        </Stack>
      </Alert>
    );
  }

  if (state.step === "done") {
    const { result } = state;
    return (
      <Alert
        color="teal"
        title={
          result.action === "merge"
            ? "Added to the archive"
            : result.action === "new"
              ? "Imported as a new archive"
              : "Already in the library"
        }
        data-import-done={result.action}
      >
        <Stack gap="xs" align="flex-start">
          <Text size="sm">{archiveLabel(result.archive)}</Text>
          {result.counts && <CountsLine counts={result.counts} />}
          <Group gap="xs">
            <Button size="xs" onClick={() => onOpen(result.archive.id)}>
              Open it
            </Button>
            <Button size="xs" variant="default" onClick={onClose}>
              Done
            </Button>
          </Group>
        </Stack>
      </Alert>
    );
  }

  const { preview } = state;
  const contents = (
    <Text size="sm" c="dimmed">
      {plural(preview.conversations, "conversation")}, {plural(preview.messages, "message")},{" "}
      {plural(preview.mediaFiles, "media file")}
      {preview.exportedAt ? `, exported ${when(preview.exportedAt)}` : ""}.
    </Text>
  );

  return (
    <Paper withBorder p="md" data-import-preview={preview.action}>
      <Stack gap="xs" align="flex-start">
        <Text fw={600}>{preview.label}</Text>
        {contents}

        {preview.action === "new" && (
          <Text size="sm">It will be stored as a new archive. The export itself is only read.</Text>
        )}
        {preview.action === "merge" && preview.counts && (
          <>
            <Text size="sm">
              The library already has an archive of this account. This export will be added to it:
            </Text>
            <CountsLine counts={preview.counts} />
          </>
        )}
        {preview.action === "already-imported" && (
          <Text size="sm">This export is already in the library. Importing it again would change nothing.</Text>
        )}
        {preview.action === "refused" && preview.refusal?.reason === "renumbered" && (
          <Alert color="yellow" title="This export doesn't line up with the archive" p="sm">
            <Text size="sm">
              It is from the same account, but {number(preview.refusal.mismatched)} of the{" "}
              {number(preview.refusal.overlapping)} messages both have carry different times. That
              happens when Viber's database was rebuilt: the same message numbers now name other
              messages, so adding this export to the archive would mix messages up. It can be
              stored as a separate archive instead, which leaves the existing one as it is.
            </Text>
          </Alert>
        )}
        {preview.action === "refused" && preview.refusal?.reason === "older" && (
          <Alert color="yellow" title="This export is older than the archive" p="sm">
            <Text size="sm">
              It was made {when(preview.refusal.exportedAt)}; the archive of this account already
              holds an export of {when(preview.refusal.archiveExportedAt)}. Adding an older export
              would put older versions of messages, names and files over newer ones. It can be
              stored as a separate archive instead, which leaves the existing one as it is.
            </Text>
          </Alert>
        )}
        {preview.action === "refused" && preview.refusal?.reason === "undated" && (
          <Alert color="yellow" title="It can't be told which is newer" p="sm">
            <Text size="sm">
              The export, or the archive of this account, doesn't say when it was made. Adding
              an export to an archive takes it for the newer of the two, so without dates it
              isn't done. It can be stored as a separate archive instead.
            </Text>
          </Alert>
        )}

        <Group gap="xs">
          {(preview.action === "new" || preview.action === "merge") && (
            <Button size="xs" onClick={() => onConfirm(preview, false)} data-import-confirm>
              {preview.action === "new" ? "Import" : "Add to the archive"}
            </Button>
          )}
          {preview.action === "refused" && (
            <Button size="xs" onClick={() => onConfirm(preview, true)} data-import-confirm>
              Store as a separate archive
            </Button>
          )}
          {preview.action === "already-imported" && preview.archiveId && (
            <Button size="xs" onClick={() => onOpen(preview.archiveId!)}>
              Open it
            </Button>
          )}
          <Button size="xs" variant="default" onClick={onClose}>
            Cancel
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}

function ArchiveRow({
  archive,
  busy,
  onOpen,
  onRemove,
}: {
  archive: ArchiveDetails;
  busy: boolean;
  onOpen: (archiveId: string) => void;
  onRemove: (archive: ArchiveDetails) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);

  return (
    <Paper withBorder p="md" data-library-archive={archive.id}>
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Text fw={600}>{archiveLabel(archive)}</Text>
            <Text size="sm" c="dimmed">
              {plural(archive.conversations, "conversation")}, {plural(archive.messages, "message")},{" "}
              {plural(archive.mediaFiles, "media file")}
            </Text>
          </Stack>
          <Group gap="xs" wrap="nowrap">
            <Button size="xs" variant="light" onClick={() => onOpen(archive.id)}>
              Open
            </Button>
            <Button
              size="xs"
              variant="subtle"
              color="red"
              disabled={busy || confirming}
              onClick={() => setConfirming(true)}
            >
              Remove
            </Button>
          </Group>
        </Group>

        {confirming && (
          <Alert color="red" title={`Remove ${archiveLabel(archive)}?`} p="sm" data-remove-confirm>
            <Stack gap="xs" align="flex-start">
              <Text size="sm">
                Its messages and media are deleted from the library. The export it was imported
                from is not touched, and pictures chosen for contacts are kept.
              </Text>
              <Group gap="xs">
                <Button
                  size="xs"
                  color="red"
                  loading={removing}
                  onClick={async () => {
                    setRemoving(true);
                    await onRemove(archive);
                    setRemoving(false);
                    setConfirming(false);
                  }}
                >
                  Remove it
                </Button>
                <Button size="xs" variant="default" disabled={removing} onClick={() => setConfirming(false)}>
                  Keep it
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}

        {archive.imports.length > 0 && (
          <Table withRowBorders={false} verticalSpacing={2} fz="xs" data-import-log>
            <Table.Tbody>
              {archive.imports.map((entry) => (
                <Table.Tr key={entry.id}>
                  <Table.Td c="dimmed" style={{ whiteSpace: "nowrap" }}>
                    {when(entry.importedAt)}
                  </Table.Td>
                  <Table.Td>{entry.sourcePath || "(the source folder)"}</Table.Td>
                  <Table.Td c="dimmed">
                    +{number(entry.added)}, {number(entry.updated)} updated
                    {entry.keptMissing > 0 ? `, ${number(entry.keptMissing)} kept` : ""}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
      </Stack>
    </Paper>
  );
}

function SourceSection({
  folder,
  busy,
  onImport,
}: {
  folder: SourceFolder;
  busy: boolean;
  onImport: (source: "skype" | "viber", found: DetectedExport) => void;
}) {
  const { source } = folder;
  const note = !folder.supported
    ? "Not supported yet: nothing in this folder is read."
    : !folder.configured
      ? "The server was given no folder for this."
      : !folder.available
        ? "The folder isn't there. Check how it is mounted."
        : folder.exports.length === 0
          ? "No export found in the folder."
          : null;

  return (
    <Stack gap={6} data-library-source={source}>
      <Group gap="xs">
        <Text fw={600} size="sm">
          {SOURCE_NAMES[source]}
        </Text>
        {note && (
          <Text size="xs" c="dimmed">
            {note}
          </Text>
        )}
      </Group>
      {folder.supported &&
        source !== "gmail" &&
        folder.exports.map((found) => (
          <Group key={found.path} justify="space-between" wrap="nowrap" data-library-export={found.path}>
            <Stack gap={0} style={{ minWidth: 0 }}>
              <Text size="sm" truncate>
                {found.name}
              </Text>
              <Text size="xs" c="dimmed">
                {size(found.sizeBytes)}, written {when(found.modifiedAt)}
              </Text>
            </Stack>
            <Button size="xs" variant="light" disabled={busy} onClick={() => onImport(source, found)}>
              Import
            </Button>
          </Group>
        ))}
    </Stack>
  );
}

/**
 * The library a ChatLens server keeps: its archives with their import history, and the
 * exports in the server's source folders that can be imported. Importing is by hand, and
 * always says what it will do before it does it. Only there is a server.
 */
export function LibraryScreen() {
  const opened = useLibraryStore((state) => state.screenOpen);
  const close = useLibraryStore((state) => state.closeScreen);
  const refreshArchives = useLibraryStore((state) => state.refresh);
  const chooseArchive = useLibraryStore((state) => state.chooseArchive);
  const [overview, setOverview] = useState<LibraryOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState<ImportStep | null>(null);

  const manager = getArchiveStore().library;
  const failure = (reason: unknown) =>
    reason instanceof Error ? reason.message : "The library server couldn't be reached.";

  const rescan = useCallback(async () => {
    if (!manager) return;
    setLoading(true);
    setError(null);
    try {
      setOverview(await manager.overview());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The library server couldn't be reached.");
    } finally {
      setLoading(false);
    }
  }, [manager]);

  useEffect(() => {
    if (opened) void rescan();
    else setImporting(null);
  }, [opened, rescan]);

  if (!manager) return null;

  const busy = importing?.step === "previewing" || importing?.step === "importing";

  const startImport = async (source: "skype" | "viber", found: DetectedExport) => {
    setImporting({ step: "previewing", source, found });
    try {
      setImporting({ step: "confirm", preview: await manager.previewImport(source, found.path) });
    } catch (reason) {
      setImporting({ step: "failed", message: failure(reason) });
    }
  };

  const confirmImport = async (preview: ImportPreview, separate: boolean) => {
    setImporting({ step: "importing", preview });
    let result: ImportResult;
    try {
      result = await manager.runImport(preview, { separate });
    } catch (reason) {
      setImporting({ step: "failed", message: failure(reason) });
      return;
    }
    // The import is done, whatever becomes of showing its effects
    setImporting({ step: "done", result });
    await showChanges(result.archive.id);
  };

  /** Lists everything again after a change, and reads the changed archive again if it is open. */
  const showChanges = async (changedArchiveId?: string) => {
    try {
      await Promise.all([rescan(), refreshArchives(changedArchiveId)]);
    } catch (reason) {
      setError(`The change was made, but the screen couldn't be brought up to date: ${failure(reason)}`);
    }
  };

  const openArchive = (archiveId: string) => {
    close();
    void chooseArchive(archiveId);
  };

  const removeArchive = async (archive: ArchiveDetails) => {
    try {
      await manager.removeArchive(archive.id);
    } catch (reason) {
      setError(failure(reason));
    }
    await showChanges();
  };

  return (
    <Modal
      opened={opened}
      onClose={close}
      size="lg"
      title={<Title order={4}>Library</Title>}
      // Not while an import is running: its result would have nowhere to show
      closeOnClickOutside={!busy}
      closeOnEscape={!busy}
    >
      <Stack gap="md" data-library-screen>
        {error && (
          <Alert icon={<IconAlertCircle size={16} />} color="red" withCloseButton onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {importing && (
          <ImportPanel
            state={importing}
            onConfirm={confirmImport}
            onClose={() => setImporting(null)}
            onOpen={openArchive}
          />
        )}

        <Stack gap="xs">
          <Group gap="xs">
            <Text fw={600}>Archives</Text>
            {overview && <Badge variant="light" color="gray">{overview.archives.length}</Badge>}
          </Group>
          {overview?.archives.length === 0 && (
            <Text size="sm" c="dimmed">
              Nothing has been imported yet.
            </Text>
          )}
          {overview?.archives.map((archive) => (
            <ArchiveRow
              key={archive.id}
              archive={archive}
              busy={busy}
              onOpen={openArchive}
              onRemove={removeArchive}
            />
          ))}
        </Stack>

        <Divider />

        <Stack gap="sm">
          <Group justify="space-between">
            <Stack gap={0}>
              <Text fw={600}>Exports that can be imported</Text>
              <Text size="xs" c="dimmed">
                From the server's source folders, which are only ever read.
              </Text>
            </Stack>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={loading}
              disabled={busy}
              onClick={() => void rescan()}
            >
              Rescan
            </Button>
          </Group>
          {!overview && loading && <Loader size="sm" />}
          {overview?.sources.map((folder) => (
            <SourceSection key={folder.source} folder={folder} busy={busy} onImport={startImport} />
          ))}
        </Stack>
      </Stack>
    </Modal>
  );
}
