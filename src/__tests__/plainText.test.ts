import { describe, expect, it } from "vitest";
import { foldForSearch, foldWithOffsets, htmlToText } from "../utils/plainText";

describe("message HTML read as text without a DOM", () => {
  it("gives the text a page would show", () => {
    expect(htmlToText('Tom &amp; Jerry <strong>said</strong> &quot;hi&quot; &#233;&nbsp;x').text).toBe(
      'Tom & Jerry said "hi" é x',
    );
    expect(htmlToText("one<br>two<br/>three").text).toBe("one\ntwo\nthree");
  });

  it("takes nothing of a tag for text, whatever its attributes hold", () => {
    expect(htmlToText('<a href="https://example.com/?a=1&amp;b=2" title="x > y">the link</a>').text).toBe(
      "the link",
    );
    expect(htmlToText("<script>alert(1)</script>shown<style>p{}</style><!-- note -->").text).toBe("shown");
  });

  it("leaves alone what only looks like a tag", () => {
    expect(htmlToText("2 &lt; 3 and a < b").text).toBe("2 < 3 and a < b");
  });

  it("gives the values of tooltips apart from the text", () => {
    const read = htmlToText('Call with <abbr title="Name in the call record: Old &amp; Name">New Name</abbr>');
    expect(read).toEqual({ text: "Call with New Name", tooltips: ["Old & Name"] });
  });
});

describe("text as a search compares it", () => {
  it("has no case and no accents", () => {
    expect(foldForSearch("Αυτοκίνητο ΠΟΔΉΛΑΤΟ Café ÀÉÎõü")).toBe("αυτοκινητο ποδηλατο cafe aeiou");
    // A sigma at the end of a word is the same letter
    expect(foldForSearch("ΔΡΟΜΟΣ δρόμος")).toBe("δρομοσ δρομοσ");
    // An accent written as a character of its own
    expect(foldForSearch("e\u0301")).toBe("e");
  });

  it("can be traced back to where each character came from", () => {
    const text = "Áe\u0301 😀ß";
    const { folded, offsets } = foldWithOffsets(text);
    expect(folded).toBe(foldForSearch(text));
    expect(offsets.length).toBe(folded.length + 1);
    expect(offsets[offsets.length - 1]).toBe(text.length);
    // The emoji is two units in both, and starts where it starts in the text
    expect(text.slice(offsets[folded.indexOf("😀")])).toBe("😀ß");
  });
});
