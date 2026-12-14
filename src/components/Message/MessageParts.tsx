import { Box, Text } from "@mantine/core";
import type { ProcessedMessage } from "../../types/messages";
import { useLook } from "../../look";
import { HighlightedText } from "./HighlightedText";
import { textMatchesSearch } from "../../utils/messageSearch";
import { useQuoteJump } from "../../hooks/useQuoteJump";

/** The "Forwarded" note above a message that was forwarded from elsewhere. */
export function ForwardedNote() {
  return (
    <Text size="xs" fs="italic" opacity={0.75} mb={2} data-forwarded>
      Forwarded
    </Text>
  );
}

/**
 * The message this one replies to, as a quote inside the bubble. Its text is plain text
 * (React escapes it), cut to a few lines. When the quoted message is in the conversation,
 * clicking the quote (or pressing Enter on it) scrolls to that message.
 */
export function QuoteBlock({
  quote,
  background = "rgba(127, 127, 127, 0.18)",
  padding = { x: 8, y: 4, radius: 4 },
  fontSize,
  searchQuery,
}: {
  quote: NonNullable<ProcessedMessage["quote"]>;
  /** Behind the quote; the default suits any bubble. */
  background?: string;
  padding?: { x: number; y: number; radius: number };
  /** In pixels, for the author and the text; the default is small. */
  fontSize?: number;
  /** Marks the parts of the quoted text that match the search. */
  searchQuery?: string;
}) {
  const authorSize = fontSize ? { fz: fontSize } : { size: "sm" };
  const textSize = fontSize
    ? { fz: fontSize, lh: `${Math.round(fontSize * 1.4)}px` }
    : { size: quote.author ? "sm" : "xs" };
  const look = useLook();
  const jumpProps = useQuoteJump(quote.messageId);
  const jump = jumpProps.onClick;

  return (
    <Box
      data-quote
      data-quote-id={quote.messageId}
      mb={6}
      px={padding.x}
      py={padding.y}
      {...jumpProps}
      style={{
        borderLeft: `3px solid ${look.quoteBar}`,
        borderRadius: padding.radius,
        background,
        cursor: jump ? "pointer" : undefined,
      }}
    >
      {quote.author && (
        <Text {...authorSize} fw={600} lineClamp={1} data-quote-author>
          {quote.author}
        </Text>
      )}
      <Text
        {...textSize}
        // Shown whole while a search matches in it, so the match isn't cut off
        lineClamp={textMatchesSearch(quote.text, searchQuery) ? undefined : 3}
        style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}
      >
        <HighlightedText text={quote.text} query={searchQuery} />
      </Text>
    </Box>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** A link with a preview: its title and site. Only web addresses get here (see sanitizeProcessedMessage). */
export function LinkCard({ link }: { link: NonNullable<ProcessedMessage["link"]> }) {
  return (
    <Box
      component="a"
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      data-link-card
      mt={6}
      px={8}
      py={6}
      style={{
        display: "block",
        color: "inherit",
        textDecoration: "none",
        borderRadius: 6,
        background: "rgba(127, 127, 127, 0.18)",
      }}
    >
      {link.title && (
        <Text size="sm" fw={600} lineClamp={2}>
          {link.title}
        </Text>
      )}
      <Text size="xs" opacity={0.8} lineClamp={1}>
        {hostOf(link.url)}
      </Text>
    </Box>
  );
}

/** A location's coordinates. Shown as text only: no map link, so nothing leaves the page. */
export function LocationLine({ location }: { location: NonNullable<ProcessedMessage["location"]> }) {
  return (
    <Text size="xs" mt={4} data-location>
      {"\u{1F4CD}"} {location.lat.toFixed(5)}, {location.lon.toFixed(5)}
    </Text>
  );
}

/** The number on a shared contact card (its name is in the message text). */
export function ContactLine({ card }: { card: NonNullable<ProcessedMessage["contactCard"]> }) {
  return card.number ? (
    <Text size="xs" mt={2} data-contact-number>
      {card.number}
    </Text>
  ) : null;
}

/** The time under a message, with a note when the message was edited. */
/**
 * A date and time such as "24 May 2023, 12:48:05 PM" that, where it has to wrap, breaks
 * between the date and the time and nowhere else.
 */
export function DateTimeText({ text }: { text: string }) {
  const cut = text.lastIndexOf(", ");
  if (cut < 0) return <span className="date-time-part">{text}</span>;
  return (
    <>
      <span className="date-time-part">{text.slice(0, cut + 1)}</span>{" "}
      <span className="date-time-part">{text.slice(cut + 2)}</span>
    </>
  );
}

export function TimeLine({
  timestampHtml,
  edited,
  mt,
}: {
  timestampHtml: string;
  edited?: boolean;
  mt: number;
}) {
  if (!edited) {
    return (
      <Text
        size="xs"
        c="dimmed"
        mt={mt}
        ml={4}
        style={{ opacity: 0.7 }}
        dangerouslySetInnerHTML={{ __html: timestampHtml }}
      />
    );
  }
  return (
    <Text size="xs" c="dimmed" mt={mt} ml={4} style={{ opacity: 0.7 }}>
      <span data-edited>edited · </span>
      <span dangerouslySetInnerHTML={{ __html: timestampHtml }} />
    </Text>
  );
}
