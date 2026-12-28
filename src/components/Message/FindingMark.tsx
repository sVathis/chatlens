import { ActionIcon, Badge, Blockquote, Code, Divider, Group, Popover, Stack, Text } from "@mantine/core";
import { IconFlagFilled } from "@tabler/icons-react";
import { Fragment } from "react";
import type { Finding } from "../../storage";
import { findingWords, severityColor } from "../../utils/findingLabels";

const WRAP = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

function FindingDetails({ finding }: { finding: Finding }) {
  return (
    <Stack gap={6} data-finding-details={finding.findingId}>
      <Group gap={6}>
        <Badge size="sm" color={severityColor(finding.severity)} variant="filled">
          {findingWords(finding.severity)}
        </Badge>
        <Badge size="sm" color="gray" variant="light">
          {findingWords(finding.category)}
        </Badge>
        {finding.confidence && (
          <Badge size="sm" color="gray" variant="outline">
            {findingWords(finding.confidence)} confidence
          </Badge>
        )}
      </Group>
      {finding.quote && (
        <Blockquote p="xs" radius="sm" style={WRAP}>
          <Text size="sm">{finding.quote}</Text>
        </Blockquote>
      )}
      {finding.reason && (
        <Text size="sm" style={WRAP}>
          <Text span fw={600}>
            The analysis says:{" "}
          </Text>
          {finding.reason}
        </Text>
      )}
      {finding.caveat && (
        <Text size="sm" c="dimmed" style={WRAP}>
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
  );
}

/**
 * What every look leaves free at each side of a message row, whatever the message: the
 * padding of its row (16px in MessageBubble and SkypeMessageBubble, 18px in
 * ViberMessageBubble). The mark stays inside it, so it covers nothing a look draws, even a
 * bubble as wide as the row (a Skype message, a picture).
 */
export const ROW_GUTTER = 16;

/**
 * Marks a message that has findings: a thin line down the bubble's side of the row and a
 * flag at the other side, which opens what the analysis said. Both are laid over the row,
 * in its gutters, and take no room, so the messages are where they would be without them
 * and nothing of them is covered. `findings` has the gravest first, which colours the mark.
 */
export function FindingMark({ findings, bubbleOnRight }: { findings: Finding[]; bubbleOnRight: boolean }) {
  const color = `var(--mantine-color-${severityColor(findings[0].severity)}-6)`;
  const label =
    findings.length === 1
      ? `Finding: ${findingWords(findings[0].severity)}, ${findingWords(findings[0].category).toLowerCase()}`
      : `${findings.length} findings, the gravest ${findings[0].severity}`;
  return (
    <>
      <span
        aria-hidden
        data-finding-line
        style={{
          position: "absolute",
          top: 2,
          bottom: 2,
          [bubbleOnRight ? "right" : "left"]: 0,
          width: 3,
          borderRadius: 2,
          background: color,
          pointerEvents: "none",
        }}
      />
      <Popover position={bubbleOnRight ? "right-start" : "left-start"} width={360} shadow="md" withArrow withinPortal>
        <Popover.Target>
          <ActionIcon
            variant="subtle"
            // No bigger than the gutter it sits in
            size={ROW_GUTTER}
            aria-label={label}
            title={label}
            data-finding-mark={findings[0].severity}
            data-finding-count={findings.length}
            style={{
              position: "absolute",
              top: 4,
              [bubbleOnRight ? "left" : "right"]: 0,
              color,
              zIndex: 1,
            }}
          >
            <IconFlagFilled size={12} />
          </ActionIcon>
        </Popover.Target>
        <Popover.Dropdown style={{ maxHeight: "60vh", overflowY: "auto" }} data-finding-popover>
          <Stack gap="sm">
            <Text size="xs" c="dimmed">
              An analysis' opinion, to check against the message and what was said around it.
            </Text>
            {findings.map((finding, index) => (
              <Fragment key={finding.findingId}>
                {index > 0 && <Divider />}
                <FindingDetails finding={finding} />
              </Fragment>
            ))}
          </Stack>
        </Popover.Dropdown>
      </Popover>
    </>
  );
}
