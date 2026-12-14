// A Map, not an object: "constructor" and the like are not entities
const NAMED = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

/**
 * Text as written in XML or in an HTML attribute, with its character entities read:
 * the five named ones and numeric references ("&#233;", "&#xE9;"). Anything else that
 * starts with "&" is left as it is. One pass, so "&amp;lt;" gives "&lt;", not "<".
 */
export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== "#") return NAMED.get(body.toLowerCase()) ?? whole;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    // Not a character XML allows (or not one at all): keep what was written
    if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) return whole;
    return String.fromCodePoint(code);
  });
}
