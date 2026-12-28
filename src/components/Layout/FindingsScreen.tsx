import {
  ActionIcon,
  Alert,
  Badge,
  Blockquote,
  Button,
  Chip,
  Code,
  Group,
  Loader,
  Modal,
  NativeSelect,
  Paper,
  Stack,
  Switch,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconAlertCircle, IconArrowRight, IconFlag, IconRefresh, IconSearch } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { navigateTo } from "../../hooks/useDeepLinkNavigation";
import {
  getArchiveStore,
  type Finding,
  type FindingRun,
  type FindingsFilter,
  type FindingsOrder,
  type FindingsResult,
} from "../../storage";
import { useFindingsStore, type Whose } from "../../store/findingsStore";
import { useLibraryStore } from "../../store/libraryStore";
import { useMessageStore } from "../../store/messageStore";
import { SEVERITIES, SEVERITY_COLORS, findingWords as words } from "../../utils/findingLabels";

/**
 * The findings of analyses made outside ChatLens (chatlens-analysis), as the server keeps
 * them: listed the gravest first, narrowed by run, severity, category, whose messages and
 * words, each with a way to the message it is about. Only there with a server library.
 *
 * ChatLens shows what the analysis said and judges nothing itself.
 */

const PAGE = 30;
// The order the server lists categories in (server/findings.ts); others come after
const CATEGORY_ORDER = [
  "threat",
  "direct_insult",
  "personal_accusation",
  "belittling",
  "hostile_criticism",
  "sarcasm",
  "other",
];

function when(iso: string | null): string {
  if (!iso) return "No date";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "No date" : date.toLocaleString();
}

const failure = (reason: unknown) =>
  reason instanceof Error ? reason.message : "The findings couldn't be read.";

/** Opens the Findings screen. Only there with a server library. */
export function FindingsButton() {
  const available = useLibraryStore((state) => state.available);
  const openScreen = useFindingsStore((state) => state.openScreen);
  if (!available || !getArchiveStore().findings) return null;
  return (
    <Tooltip label="Findings">
      <ActionIcon variant="subtle" size="lg" aria-label="Findings" data-findings-button onClick={openScreen}>
        <IconFlag size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

function FindingCard({ finding, onOpen }: { finding: Finding; onOpen: (finding: Finding) => void }) {
  return (
    <Paper withBorder p="md" data-finding={finding.findingId} data-finding-message={finding.messageId ?? ""}>
      <Stack gap="xs">
        <Group gap="xs" justify="space-between" align="flex-start">
          <Group gap={6}>
            <Badge color={SEVERITY_COLORS[finding.severity] ?? "gray"} variant="filled" data-finding-severity>
              {words(finding.severity)}
            </Badge>
            <Badge color="gray" variant="light" data-finding-category>
              {words(finding.category)}
            </Badge>
            {finding.confidence && (
              <Tooltip label="How sure the analysis said it was">
                <Badge color="gray" variant="outline">
                  {words(finding.confidence)} confidence
                </Badge>
              </Tooltip>
            )}
          </Group>
          {finding.inLibrary ? (
            <Button
              size="xs"
              variant="light"
              rightSection={<IconArrowRight size={14} />}
              onClick={() => onOpen(finding)}
              data-finding-open
            >
              Open message
            </Button>
          ) : (
            <Tooltip label="No archive in the library has this message, so it can't be opened here">
              <Badge color="gray" variant="dot" data-finding-missing>
                Not in the library
              </Badge>
            </Tooltip>
          )}
        </Group>

        <Text size="xs" c="dimmed">
          {[finding.senderName, finding.conversationTitle && `in ${finding.conversationTitle}`, when(finding.timestamp)]
            .filter(Boolean)
            .join(" · ")}
        </Text>

        {finding.quote && (
          <Blockquote p="sm" radius="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-finding-quote>
            {finding.quote}
          </Blockquote>
        )}
        {finding.reason && (
          <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            <Text span fw={600}>
              The analysis says:{" "}
            </Text>
            {finding.reason}
          </Text>
        )}
        {finding.caveat && (
          <Text size="sm" c="dimmed" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            <Text span fw={600}>
              But:{" "}
            </Text>
            {finding.caveat}
          </Text>
        )}
        <Text size="xs" c="dimmed">
          From the analysis <Code>{finding.run}</Code>
        </Text>
      </Stack>
    </Paper>
  );
}

export function FindingsScreen() {
  const opened = useFindingsStore((state) => state.screenOpen);
  const close = useFindingsStore((state) => state.closeScreen);
  const reader = getArchiveStore().findings;
  const marksOn = useFindingsStore((state) => state.marksOn);
  const setMarksOn = useFindingsStore((state) => state.setMarksOn);

  const [run, setRun] = useState("");
  const [severities, setSeverities] = useState<string[]>([]);
  const [category, setCategory] = useState("");
  // Kept between visits, and what the marks in a conversation go by too
  const whose = useFindingsStore((state) => state.whose);
  const setWhose = useFindingsStore((state) => state.setWhose);
  const [order, setOrder] = useState<FindingsOrder>("severity");
  const [typed, setTyped] = useState("");
  const [query] = useDebouncedValue(typed, 250);

  const [runs, setRuns] = useState<FindingRun[] | null>(null);
  const [result, setResult] = useState<FindingsResult | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]);
  // The categories there are to choose from: as counted while none was chosen
  const [categories, setCategories] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState<string | null>(null);
  // Counts the readings, so an answer that was overtaken by a newer question is dropped
  const reading = useRef(0);
  // Raised to read everything again (after the folder was read again)
  const [revision, setRevision] = useState(0);

  const filter = useCallback(
    (): FindingsFilter => ({
      run: run || undefined,
      severities: severities.length > 0 ? severities : undefined,
      categories: category ? [category] : undefined,
      mine: whose === "all" ? undefined : whose === "mine",
      query: query.trim() || undefined,
      order,
    }),
    [run, severities, category, whose, query, order],
  );

  // The first page, whenever the screen opens or what is asked for changes
  useEffect(() => {
    if (!opened || !reader) return;
    const ticket = ++reading.current;
    setLoading(true);
    setError(null);
    Promise.all([reader.list({ ...filter(), limit: PAGE }), reader.runs()])
      .then(([listed, known]) => {
        if (ticket !== reading.current) return;
        setResult(listed);
        setFindings(listed.findings);
        setRuns(known);
        // A run that is gone from the folder can't stay chosen: the list would show
        // "All analyses" while still asking for it
        if (run && !known.some((each) => each.run === run)) setRun("");
        if (!category) {
          const seen = Object.keys(listed.byCategory);
          const rank = (name: string) =>
            CATEGORY_ORDER.includes(name) ? CATEGORY_ORDER.indexOf(name) : CATEGORY_ORDER.length;
          setCategories(seen.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)));
        }
      })
      .catch((reason: unknown) => {
        if (ticket === reading.current) setError(failure(reason));
      })
      .finally(() => {
        if (ticket === reading.current) setLoading(false);
      });
  }, [opened, reader, filter, run, category, revision]);

  const showMore = async () => {
    if (!reader) return;
    const ticket = ++reading.current;
    setLoading(true);
    try {
      const more = await reader.list({ ...filter(), limit: PAGE, offset: findings.length });
      if (ticket !== reading.current) return;
      setResult(more);
      setFindings((shown) => [...shown, ...more.findings]);
    } catch (reason) {
      if (ticket === reading.current) setError(failure(reason));
    } finally {
      if (ticket === reading.current) setLoading(false);
    }
  };

  const rescan = async () => {
    if (!reader) return;
    setLoading(true);
    setError(null);
    setScanned(null);
    try {
      const scan = await reader.rescan();
      const parts = [
        scan.imported.length > 0 && `${scan.imported.length} read`,
        scan.removed.length > 0 && `${scan.removed.length} removed`,
        scan.problems.length > 0 && `${scan.problems.length} couldn't be read`,
      ].filter(Boolean);
      setScanned(
        !scan.available
          ? "The server has no findings folder to read (CHATLENS_FINDINGS), or it isn't there right now."
          : parts.length > 0
            ? `Analyses: ${parts.join(", ")}.`
            : "Nothing has changed in the findings folder.",
      );
    } catch (reason) {
      // Not read again: that would clear the error before it is seen, and nothing changed
      setError(failure(reason));
      setLoading(false);
      return;
    }
    // The marks on the conversation behind this screen are read again too
    useFindingsStore.getState().forgetMarks();
    setRevision((count) => count + 1);
  };

  const openMessage = async (finding: Finding) => {
    const { conversationId, messageId, archiveId: wanted } = finding;
    if (!conversationId || !messageId) return;
    close();
    // The archive that has the message first, when it isn't the one on screen. The link is
    // followed once it is open: asked for before, it would be looked for in the archive
    // still on screen, and fail there
    const { archiveId, openArchive } = useMessageStore.getState();
    if (wanted && wanted !== archiveId) {
      await openArchive(wanted);
      // It couldn't be opened (which it says), or another archive was chosen meanwhile
      if (useMessageStore.getState().archiveId !== wanted) return;
    }
    navigateTo({ conversationId, messageId });
  };

  if (!reader) return null;
  const none = result !== null && result.runs === 0;
  const filtered = run !== "" || severities.length > 0 || category !== "" || whose !== "all" || query.trim() !== "";

  return (
    <Modal opened={opened} onClose={close} size="xl" title={<Text fw={700} size="lg">Findings</Text>}>
      <Stack gap="md" data-findings-screen>
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <Text size="sm" c="dimmed">
            What an analysis made outside ChatLens marked in your messages. Each is that analysis' opinion, for you
            to check against the message and what was said around it. A person or a chat with no findings may simply
            never have been analysed.
          </Text>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconRefresh size={14} />}
            loading={loading}
            onClick={() => void rescan()}
            style={{ flexShrink: 0 }}
            data-findings-rescan
          >
            Read again
          </Button>
        </Group>

        <Switch
          size="sm"
          checked={marksOn}
          onChange={(event) => setMarksOn(event.currentTarget.checked)}
          label="Mark messages that have a finding"
          description={
            marksOn
              ? "A flag and a coloured line beside each such message. Turn off to see conversations exactly as their app shows them, for a screenshot."
              : "Off: conversations look exactly as their app shows them, with nothing added."
          }
          data-findings-marks-switch
        />

        {error && (
          <Alert icon={<IconAlertCircle size={16} />} color="red" withCloseButton onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        {scanned && (
          <Alert color="blue" variant="light" withCloseButton onClose={() => setScanned(null)} data-findings-scanned>
            {scanned}
          </Alert>
        )}

        {none ? (
          <Alert color="blue" title="There are no findings yet" data-findings-none>
            <Text size="sm">
              The server reads findings from the folder it is given as <Code>CHATLENS_FINDINGS</Code>: each analysis a
              folder with a <Code>findings.json</Code>, as chatlens-analysis writes it. It looks there when it starts
              and every few minutes; "Read again" looks now.
            </Text>
          </Alert>
        ) : (
          <>
            <Group gap="sm" align="flex-end">
              <NativeSelect
                label="Analysis"
                size="xs"
                value={run}
                onChange={(event) => setRun(event.currentTarget.value)}
                data={[
                  { value: "", label: "All analyses" },
                  ...(runs ?? []).map((known) => ({ value: known.run, label: `${known.run} (${known.findings})` })),
                ]}
                data-findings-run
              />
              <NativeSelect
                label="Category"
                size="xs"
                value={category}
                onChange={(event) => setCategory(event.currentTarget.value)}
                data={[
                  { value: "", label: "All categories" },
                  ...categories.map((name) => ({ value: name, label: words(name) })),
                ]}
                data-findings-category
              />
              <NativeSelect
                label="Whose messages"
                size="xs"
                value={whose}
                onChange={(event) => setWhose(event.currentTarget.value as Whose)}
                data={[
                  { value: "all", label: "Anyone's" },
                  { value: "others", label: "Other people's" },
                  { value: "mine", label: "My own" },
                ]}
                data-findings-whose
              />
              <NativeSelect
                label="Order"
                size="xs"
                value={order}
                onChange={(event) => setOrder(event.currentTarget.value as FindingsOrder)}
                data={[
                  { value: "severity", label: "Gravest first" },
                  { value: "newest", label: "Newest first" },
                  { value: "oldest", label: "Oldest first" },
                ]}
                data-findings-order
              />
            </Group>
            <Group gap="sm" align="center">
              <Chip.Group multiple value={severities} onChange={setSeverities}>
                <Group gap={6}>
                  {SEVERITIES.map((severity) => (
                    <Chip key={severity} value={severity} size="xs" color={SEVERITY_COLORS[severity]} data-findings-severity={severity}>
                      {words(severity)}
                    </Chip>
                  ))}
                </Group>
              </Chip.Group>
              <TextInput
                size="xs"
                placeholder="Words in the quote or the reason"
                aria-label="Search the findings"
                leftSection={<IconSearch size={14} />}
                value={typed}
                onChange={(event) => setTyped(event.currentTarget.value)}
                style={{ flexGrow: 1, minWidth: 180 }}
                data-findings-search
              />
            </Group>

            {result && (
              <Group gap="xs" data-findings-total={result.total}>
                <Text size="sm" fw={600}>
                  {result.total.toLocaleString()} {result.total === 1 ? "finding" : "findings"}
                </Text>
                {SEVERITIES.filter((severity) => result.bySeverity[severity]).map((severity) => (
                  <Badge key={severity} color={SEVERITY_COLORS[severity]} variant="light">
                    {result.bySeverity[severity].toLocaleString()} {severity}
                  </Badge>
                ))}
                {loading && <Loader size="xs" />}
              </Group>
            )}
            {!result && loading && <Loader size="sm" />}
            {result?.indexing && (
              <Text size="xs" c="dimmed">
                The server is still indexing an archive: some messages may show as not in the library until it is done.
              </Text>
            )}
            {result?.total === 0 && (
              <Text size="sm" c="dimmed" data-findings-empty>
                {filtered ? "No finding matches these limits." : "The analyses found nothing."}
              </Text>
            )}

            {findings.map((finding) => (
              <FindingCard key={finding.findingId} finding={finding} onOpen={(chosen) => void openMessage(chosen)} />
            ))}

            {result && findings.length < result.total && (
              <Button variant="default" loading={loading} onClick={() => void showMore()} data-findings-more>
                Show more ({(result.total - findings.length).toLocaleString()} left)
              </Button>
            )}
          </>
        )}
      </Stack>
    </Modal>
  );
}
