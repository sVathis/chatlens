/** How findings are worded and coloured wherever they are shown. */

export const SEVERITIES = ["high", "medium", "low"];
export const SEVERITY_COLORS: Record<string, string> = { high: "red", medium: "orange", low: "yellow" };

/** A label as the analysis writes it ("direct_insult"), in words. */
export function findingWords(label: string): string {
  const text = label.replace(/_/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "Unlabelled";
}

/** The Mantine colour of a severity; grey for one the analysis made up. */
export const severityColor = (severity: string) => SEVERITY_COLORS[severity] ?? "gray";
