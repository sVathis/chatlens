import { splitSearchMatches } from "../../utils/messageSearch";

/**
 * Plain text with the parts that match a search marked, like the matches in a message's
 * own text. The text stays text: it is never read as HTML.
 */
export function HighlightedText({ text, query = "" }: { text: string; query?: string }) {
  if (!query.trim()) return <>{text}</>;
  return (
    <>
      {splitSearchMatches(text, query).map((part, index) =>
        part.match ? (
          <mark
            key={index}
            data-search-match
            style={{ backgroundColor: "rgba(255, 255, 0, 0.4)", color: "inherit", padding: "2px 0" }}
          >
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}
