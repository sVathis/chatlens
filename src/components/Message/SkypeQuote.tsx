import { Box, Text } from "@mantine/core";
import { IconArrowBackUp } from "@tabler/icons-react";
import { formatSkypeFullTime, formatSkypeQuoteTime } from "../../look/skype";
import type { ProcessedMessage } from "../../types/messages";
import { useQuoteJump } from "../../hooks/useQuoteJump";
import { HighlightedText } from "./HighlightedText";
import { textMatchesSearch } from "../../utils/messageSearch";

/**
 * The message a Skype message replies to, as Skype shows it at the top of the bubble: a
 * reply arrow, the quoted text in italics, who wrote it and when, and a rule under it.
 * When the quoted message is in the conversation, clicking the quote scrolls to it.
 */
export function SkypeQuote({
  quote,
  replyTimestamp,
  searchQuery,
  standalone = false,
}: {
  quote: NonNullable<ProcessedMessage["quote"]>;
  /** When the reply was sent: the quote's time is written relative to it. */
  replyTimestamp: string;
  /** Marks the parts of the quoted text that match the search. */
  searchQuery?: string;
  /** Not followed by the reply's text in the same bubble (a photo or file): no rule under it. */
  standalone?: boolean;
}) {
  const jumpProps = useQuoteJump(quote.messageId);
  const time = quote.timestamp ? formatSkypeQuoteTime(quote.timestamp, replyTimestamp) : "";
  const meta = [quote.author, time].filter(Boolean).join(", ");
  const matchesSearch = textMatchesSearch(quote.text, searchQuery);

  return (
    <Box
      data-quote
      data-skype-quote
      data-quote-id={quote.messageId}
      mb={standalone ? 0 : 12}
      pb={standalone ? 0 : 14}
      {...jumpProps}
      style={{
        borderBottom: standalone
          ? undefined
          : "1px solid light-dark(rgba(0, 0, 0, 0.38), rgba(255, 255, 255, 0.38))",
        cursor: jumpProps.onClick ? "pointer" : undefined,
      }}
    >
      <IconArrowBackUp size={22} stroke={1.6} aria-hidden style={{ display: "block", marginBottom: 8 }} />
      <Box pl={18}>
        <Text
          fz={14}
          lh="21px"
          fs="italic"
          // Cut to a few lines, except while a search matches in it: the match may be
          // further down, and this may be the only copy of the quoted message
          lineClamp={matchesSearch ? undefined : 6}
          data-quote-expanded={matchesSearch || undefined}
          data-quote-text
          style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}
        >
          <HighlightedText text={quote.text} query={searchQuery} />
        </Text>
        {meta && (
          <Text
            fz={12}
            lh="16px"
            mt={10}
            opacity={0.8}
            data-quote-meta
            title={quote.timestamp ? formatSkypeFullTime(quote.timestamp) : undefined}
          >
            {meta}
          </Text>
        )}
      </Box>
    </Box>
  );
}
