import { Box, Text } from "@mantine/core";
import { useQuoteJump } from "../../hooks/useQuoteJump";
import { viberLook as look } from "../../look";
import { VIBER_QUOTE_OTHER, VIBER_QUOTE_OWN } from "../../look/viber";
import type { ProcessedMessage } from "../../types/messages";
import { textMatchesSearch } from "../../utils/messageSearch";
import { HighlightedText } from "./HighlightedText";

/**
 * The message a Viber message replies to, as Viber for desktop shows it at the top of the
 * bubble: a panel a shade darker than the bubble with a dark bar at its left, the quoted
 * person's name in bold and their text under it, both at the size of the message's text.
 * When the quoted message is in the conversation, clicking the quote scrolls to it.
 */
export function ViberQuote({
  quote,
  isOwner,
  searchQuery,
  inset = 0,
}: {
  quote: NonNullable<ProcessedMessage["quote"]>;
  /** Whose bubble the quote is in: the panel's colour follows the bubble's. */
  isOwner: boolean;
  /** Marks the parts of the quoted text that match the search. */
  searchQuery?: string;
  /** How far the panel reaches into the bubble's side padding, in pixels. */
  inset?: number;
}) {
  const jumpProps = useQuoteJump(quote.messageId);
  // Cut to a few lines, except while a search matches in it: the match may be further
  // down, and this may be the only copy of the quoted message
  const matchesSearch = textMatchesSearch(quote.text, searchQuery);

  return (
    <Box
      data-quote
      data-viber-quote
      data-quote-id={quote.messageId}
      mb={8}
      mx={-inset}
      {...jumpProps}
      style={{
        padding: "9px 13px",
        borderLeft: `4px solid ${look.quoteBar}`,
        borderRadius: 6,
        background: isOwner ? VIBER_QUOTE_OWN : VIBER_QUOTE_OTHER,
        cursor: jumpProps.onClick ? "pointer" : undefined,
      }}
    >
      {quote.author && (
        <Text fz={16} lh="24px" fw={600} lineClamp={1} data-quote-author>
          {quote.author}
        </Text>
      )}
      <Text
        fz={16}
        lh="24px"
        lineClamp={matchesSearch ? undefined : 3}
        data-quote-text
        data-quote-expanded={matchesSearch || undefined}
        style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}
      >
        <HighlightedText text={quote.text} query={searchQuery} />
      </Text>
    </Box>
  );
}
