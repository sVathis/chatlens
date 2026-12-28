# 🔍 ChatLens

The best Skype and Microsoft Teams export viewer you'll ever find. ChatLens transforms your exported chat data into a native-like recreation of Skype's interface – right in your browser.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Bun](https://img.shields.io/badge/runtime-bun-red)](https://bun.sh)
[![React](https://img.shields.io/badge/react-18+-blue.svg)](https://reactjs.org/)
[![TypeScript](https://img.shields.io/badge/typescript-5+-blue.svg)](https://www.typescriptlang.org/)

<div align="center">
   <img src="docs/screenshots/message-view.png" alt="Message View" width="640">

### 🚀 **[Open ChatLens →](https://svathis.github.io/chatlens/)**

[![Launch App](https://img.shields.io/badge/🌐_Launch_App-View_Your_Conversations-blue?style=for-the-badge)](https://svathis.github.io/chatlens/)

No installation required • Runs in your browser • Privacy-first

</div>

> ChatLens began as a fork of [SkypeLens](https://github.com/thongtech/skypelens) by Vorapol Rinsatitnon (MIT licensed), and it keeps all of SkypeLens' Skype and Teams support. The name reflects where it is going: one viewer for chat exports from several apps.

## ❓ Why ChatLens?

**Skype shut down on 5th May 2025**, leaving millions of users with years of conversation history locked in difficult-to-read JSON files. Microsoft's official [Skype viewer](https://go.skype.com/skype-parser) was already severely limited before the shutdown:

- **Cannot handle large JSON conversation files** – Crashes or hangs with files over 100MB, making it useless for users with years of chat history
- **Poor, outdated UI** – Barely functional interface that's harder to navigate than the original Skype
- **Missing media support** – Images and videos don't display properly
- **No translation support** – Multilingual conversations become unreadable
- **Broken HTML rendering** – Links and formatted text display as raw HTML entities instead of proper content

**ChatLens solves all of these problems** whilst Microsoft pushes users toward Teams without providing proper archival tools. Your Skype memories deserve better than Microsoft's abandoned parser.

## ✨ Features

- 🎨 **Skype-like Interface** – A UI recreation with dark/light themes matching the original Skype design
- 🔒 **Privacy First** – Everything processes locally in your browser; no data ever sent to servers
- 🚀 **No File Size Limits** – Handles massive `messages.json` files (500MB+) with streaming parser and virtual scrolling
- 🖼️ **Full Media Support** – Upload entire Skype export folder to view images, videos, and all media files alongside conversations
- 🧩 **Teams export support** – Also works with Microsoft Teams exports that share the same (or very similar) `messages.json` structure
- 🟣 **Viber export support** – Also opens the `viber_export.json` written by the [ViberPC-Export](https://github.com/sVathis/ViberPC-Export) tool, with its photos, videos, voice messages, files, stickers, quotes and reactions (see [Opening a Viber export](#opening-a-viber-export)). It is shown in a look close to Viber's: purple accent, rounded bubbles, group avatars, a voice-message player and click-to-jump quotes.
- 🔍 **Message Search** – Search the open conversation with real-time filtering, match highlighting, and result navigation. A search covers the whole conversation, including messages not loaded yet and the text of quoted messages; matching ignores upper and lower case but is otherwise exact (accents and spacing must match)
- 🌗 **Light and dark** – Follows your browser's (or system's) light or dark setting. The sun/moon button at the top of the sidebar overrides it with Light or Dark, remembered in this browser, and **Match browser** goes back to following the setting
- ⚡ **Performance Optimised** – Virtual scrolling, lazy loading, and memory-efficient rendering for smooth browsing

### 💬 Supported Message Types
| Type | Description |
|------|-------------|
| 💬 `RichText` | Standard text messages with HTML formatting |
| 🌐 `Translation` | Automatically shows correct language based on sender |
| 👥 `ThreadActivity` | System messages (member additions, settings changes) |
| 📞 `Event/Call` | Call logs with duration and participant information |
| ℹ️ `Notice` | System notifications and announcements |
| 🃏 `PopCard` | Card-based notifications |
| 🖼️ `UriObject` | Image messages with thumbnails |
| 📎 `Media_GenericFile` | File attachments |
| 🎥 `Media_Video` | Video messages with preview support |
| 📝 `Text` | Legacy text messages (fallback support) |
| 🔗 `InviteFreeRelationshipChanged` | Relationship change notifications |

### 🌐 Translation Handling
ChatLens intelligently processes Skype's built-in translation feature:
- **Messages you sent** – Displays the original message in your language
- **Messages you received** – Shows the translated message in your language
- **Automatic detection** – Parses translation metadata from message content without manual configuration

**Note**: Translation support only works with Skype exports. Teams exports lack translation metadata.

### 🖼️ Media Support
- **Format Support** – Displays common image formats (JPG, PNG, GIF) and video formats (MP4, AVI)
- **Thumbnail Strip** – Browse all media in a conversation with scrollable thumbnails and position counter
- **Image Viewer** – Zoom from 0.5× to 5× with mouse wheel, pan by dragging when zoomed in
- **Keyboard Controls** – Navigate with arrow keys, zoom with `+`/`-`/`0`, download media, close with `Escape`

## 🚀 Quick Start

### Exporting Your Skype / Teams Data

1. Go to [https://go.skype.com/export](https://go.skype.com/export) (Skype) or [https://teams.live.com/dataexport](https://teams.live.com/dataexport) (Teams)
2. Request your data export
3. Download and extract the archive when ready

(Teams export is for personal Microsoft accounts on Teams.)

### Using ChatLens

1. Open [ChatLens](https://svathis.github.io/chatlens/) in your browser

   <div align="center">
      <img src="docs/screenshots/upload.png" alt="Upload Skype Data" width="640">
   </div>

2. **Choose your upload method:**
   - **Conversations only** – Drag and drop `messages.json` (or a single extracted conversation JSON with `id` and `MessageList`) or click to select it
   - **Full media support** – Click "Select Export Directory" and choose the entire extracted Skype export folder
3. Browse your conversations with the familiar Skype interface!

### Opening a Viber export

ChatLens opens the structured export that [ViberPC-Export](https://github.com/sVathis/ViberPC-Export) writes (`python viber.py json`, after `python viber.py media` so the media files have a path). Its format is `viberpc-export`, **version 1**; a newer version is refused with a message instead of being shown wrongly.

- **Everything, with media** – Click "Select Export Directory" and choose the `export/` folder (the folder holding `viber_export.json` and `media/`). A parent of that folder works too: media is found relative to the folder holding the JSON.
- **Conversations only** – Drop or select `viber_export.json` on its own. Photos, voice messages and files then show "not in this export".
- **What is shown** – Text with its line breaks and links; photos and videos (a video that was only exported as a thumbnail shows that still), with captions; voice messages with a player; files as downloads; stickers; link previews (title and site, taken from the export, never fetched); a location's address and coordinates as text (there is no map link, so nothing is sent anywhere); contact cards; calls and system messages in the middle of the chat (a message the exporter could not read, which it writes as "[system message]", is shown as "Call or notice — details not in this export", in the chat and in the list, including for archives a server library already holds: a call answered on another device is one of these today); quotes (the text quoted, as in the export); and "edited" and "forwarded" marks. A chat is labelled as a group (with its size) or a community.
- **Reactions** – Shown as chips under the message they are for, from both places the export keeps them: counts on messages (groups and communities) and the separate records of one-to-one chats, per person with the latest one counting and a reaction taken back removed. The owner's own reaction is counted with the others'.
- **Who is who** – You are `viber:self`; everyone else is `viber:<contact id>`. Chats are `viber:<chat id>` and messages are the exporter's event IDs, so [deep links](#-deep-links-and-message-permalinks) work: `#conversationId=viber%3A10&messageId=104`.
- **Calls** – The export records no direction or length for a call, so a call is shown as "Call with <name>" and nothing more.
- **Look** – A Viber export is shown the way Viber for desktop does: an off-white page, a white header with the person's picture, name and phone number and Viber's five icons at its right (see below), white bubbles for other people and light blue ones for you on the right, the date and time inside each bubble ("Edited 24 May 2023, 2:32:05 PM", with a reply arrow on replies), Viber's round heart beside each bubble, quotes that name whose message they quote, calls drawn to match Viber's own (its grey bubble with white text and a round phone or camera badge, red for a call you missed, the time alone as in "9:53 PM" with the full date and time in a tooltip and shown in its place when the time is clicked or tapped, and no heart; Viber's grey and red are darkened so the white text can be read), and dates and system messages as small pills (a system message with its own date and time under its text, which Viber doesn't show). In groups and communities, other people get a coloured name and their picture beside the last message of each run. Viber's purple stays the accent. A photo or video with a caption is one bubble, as in Viber: the picture fills its top edge to edge with the date and time on its corner, and the caption wraps under it at its width (the bubble is at least 200px wide); a voice message has a play button and a progress bar you can click, a file is a card, and a quote that points at a message in the chat scrolls to it when clicked. The export records no read receipts, so those aren't shown. ViberPC-Export writes what Viber's database establishes about a call, and a call the export says nothing more about names only who it was with. Viber puts calls in the middle of the chat, and so does ChatLens unless the export gives a call a side: `outgoing` on a call is the side of the chat it is shown on, and `call` has `incoming` (who rang, which is not the same thing: an incoming call answered on another device is on your side), `video`, `missed`, `answeredElsewhere` and `durationMs` (how long the two were connected). The call says what Viber says ("Answered on another device", "Missed video call", "Incoming video call (0:29)"), and has a camera instead of the phone for a video call and, when the export says who rang, an arrow before the time; nothing is guessed from the side. A missed call shows no length. Viber's words don't name the other person, who is in a tooltip, so a search for their name still finds the call. A Skype export is shown the way Skype for desktop did: a white page (dark grey in the dark scheme), the day as a line across the chat ("Wednesday, 24 May, 2023"), other people's messages in flat grey bubbles with their picture, name, date and time above the first of each run and the reaction smiley beside them, and your own in light cyan on the right with the date and time above. A reply shows the message it quotes at the top of its bubble, as Skype does: a reply arrow, the quoted text in italics, who wrote it and when (the quoted message's own date and time), and a rule above the reply; clicking the quote scrolls to the quoted message when it is in the chat. Later messages of a run show their date and time beside them. Every message shows its own date and time, to the second ("24 May 2023, 12:48:05 PM"), except a Viber call, which shows the time as Viber does and the date when its time is clicked, unlike the apps, which show the time alone with the date further up the chat: an archive is read and screenshot a few messages at a time, and each one should say when it was sent. The weekday is in a tooltip.
- **One name per person (Skype)** – A Skype call record carries its own names for the people in the call, which can differ from the name a person has on their messages (a profile name, or an older one). The call line names each person as the rest of the conversation does; where the call record's name differs, it is kept in a tooltip on the name (dotted underline), and search still finds the call by it.
- **Edited messages kept more than once (Viber)** – Viber's database sometimes keeps an edited message several times: the message itself, already with its final text, and one more record for each edit, marked edited and timed when the edit was made. Viber shows one message, but the export has them all, with nothing that links them, so the same text would appear several times in a row. ChatLens shows such a message once, where and when it was sent, marked **Edited**; here "Edited" is a button (dotted underline) that lists every edit with its date and time and what the message then said, oldest first. A record is taken for an edit only when it is marked edited and an earlier record by the same person, of the same kind and not marked edited, has exactly the same text (within an hour for a text under 40 characters, within a day for a longer one); going back from the last such record to the message, that person's edit records of the same kind whose text is nearly the same (at least 80% of its pairs of letters in common) are that message's earlier wordings, and the first that isn't ends them (nothing in the export tells an earlier wording from a near copy sent and edited in that time, so "nearly" is strict). Anything less certain stays as it is in the export, as separate bubbles: the same text sent twice with no edit mark is two messages. A link to one of the folded records opens the message, a search finds it by a word that only an earlier wording has, and a message shows its own reactions, or, when it has none, those of one of its folded records (they aren't added up, since an edit record may be a copy of the message, reactions included). The export and the stored archive keep every record; the conversation list still counts records, so its number can be higher than the bubbles you see.
- **Text formatting (Viber)** – Viber's own formatting is shown as Viber shows it: `*bold*`, `_italic_`, `~strikethrough~` and ```` ```monospace``` ````, combined too (`*_bold italic_*`). As in Viber, a marker formats only when it touches the text it wraps and isn't part of a word: the closing one must not be followed by a letter or digit (`*Viber*bots` stays as typed), while punctuation and quote marks may sit outside either one (`«_like this_»`, `*so!*»`). A doubled marker (`**bold**`) formats like a single one. Bold, italic and strikethrough end on the line they start on; monospace may run over lines and shows what is in it as typed. Anything else stays as typed: a marker that doesn't pair, `2*3`, `snake_case`, and markers in a web address, which stays a link (a marker at its end is part of it unless it closes formatting opened before the address on that line: `_see https://example.com_`). Quotes, the Edited list and the conversation list show the words without the markers, and a search finds the words, not the markers. A search match that runs from plain text into formatted text (or out of it) finds the message but isn't highlighted in it.
- **Header icons (Viber)** – A Viber chat's header has Viber for desktop's five outline icons, in its order: a magnifying glass, add participant, voice call, video call and, in Viber's purple, an (i). The magnifying glass is ChatLens' search. The (i) opens a menu when the mouse is over it (or on a click, a tap, or Enter or Space from the keyboard) with what the other looks keep as header buttons: **Media gallery** (when the chat has media), **Load all messages** (while there are more to load; greyed out while they load) and the switch to the other person's perspective, which is ticked and reads "Switch back to your perspective" while it is on. Add participant, voice call and video call are there only so the header looks like Viber's: an archive can't call anyone, so they do nothing and say "not available in ChatLens" to a tooltip and to a screen reader. In a pane narrower than 520px those three are left out, so the name and number keep their room. Skype exports keep the four separate buttons.
- **Contact pictures (Skype and Viber)** – Neither export contains profile pictures, so each person shows their initials on a colour of their own until you choose a picture: click their avatar beside a message (or, in Viber, in the chat's header), then **Choose picture…** (an image of 5 MB or less). The picture is stored in this browser only (IndexedDB), or, when ChatLens runs with its server library, on the server (see below): a Skype person by their Skype ID, a Viber person by their phone number (so the same person keeps their picture in any Viber export), or, without a number, by their contact ID within the exporting account, and a Viber group by its chat ID within that account. An account is known by your own number in the export: when the export doesn't have it, pictures of people without a number, of groups and of you are shown only until the page closes, since a name doesn't tell two accounts apart. A contact and a chat never share a picture, and when you swap roles the header shows your own name, number and picture, shows on all their messages and on your chat with them in the list, and stays across reloads and exports until you pick **Remove picture**. If the browser can't store a picture (for example in a private window) it is shown only until the page closes and its menu says so; if it can't delete one, ChatLens says so and keeps showing it, since it would come back on the next visit.

## 🔗 Deep Links and Message Permalinks

Every message has a stable link, so reports, notes or other tools can point straight at it.

### Canonical URL format

```
<ChatLens base URL>#conversationId=<Conversation.id>&messageId=<Message.id>
```

- `conversationId` is the conversation's `id` from the export and `messageId` is the original message `id`, both percent-encoded (standard URL encoding).
- `messageId` is optional; without it the link opens the conversation.
- The base URL is wherever ChatLens is served: `http://localhost:5173/` in development, `https://svathis.github.io/chatlens/` on GitHub Pages, or any other host, port or sub-path.
- Links contain identifiers only, never message text.
- The identifiers are after the `#`, so following a link in an open ChatLens tab doesn't reload the page and the loaded export stays in memory.
- Older links with the identifiers after `?` (`?conversationId=…&messageId=…`) still work; ChatLens rewrites them to the `#` form when it opens them.

Examples:

```
http://localhost:5173/#conversationId=8%3Alive%3A.cid.0123456789abcdef&messageId=1700000000001
https://svathis.github.io/chatlens/#conversationId=19%3Aabc.def_01%40thread.skype&messageId=1700000000002
```

### Opening a link

- **Export already loaded in this tab** (a report link aimed at this tab, a link pasted into its address bar, or Back/Forward): ChatLens selects the conversation, loads as much history as needed, scrolls the message to the centre and highlights it, with the surrounding messages around it. Any active search is cleared so it can't hide the target.
- **Fresh tab, nothing loaded**: ChatLens keeps nothing between visits, so it shows the upload screen with a note about the link. Load the export and it jumps to the message automatically.
- **Fresh tab while another ChatLens tab has the export loaded**: a tab whose export contains that message (not just the conversation) takes over.
  - If the fresh tab is the one `report.html` links open in (see below), it asks that tab for a copy of the export and shows a short code. The tab with the export asks you, showing the same code: **Allow copy** sends the export, and the fresh tab shows the message itself, so later report links open there without loading anything. Allow only when the codes match.
  - Any other fresh tab (e.g. from a `report.md` link or a pasted link) hands the link over: the tab with the export jumps to the message, and the fresh tab says so. Only the two IDs are passed, so this doesn't add another copy of the export.
  - Tabs that were already open when you updated (or renamed from SkypeLens) still run the old code, which talks on the old channel names. They and updated tabs can't find each other or share an export, so reload every open tab once after updating.
  - If you click another link while the copy waits for your answer, the newest link wins. When a different tab holds it, that tab is asked instead and the first question is withdrawn. When no tab holds it, the copy is dropped and the report's tab says so; it keeps the newest link, ready for you to load the export.

#### How the export copy is protected

Any page on the same origin as ChatLens can talk to ChatLens tabs. On GitHub Pages that's every project page of the same user (`<user>.github.io/*`). The copy is designed so that such a page can't get your export:

- **Nothing private on the shared channel.** Tabs find each other on a `BroadcastChannel`, which every same-origin page can read, so only the two IDs go there.
- **A private connection for the copy.** A small SharedWorker hands the two tabs the two ends of a new `MessageChannel`. No other page holds those ends, so knowing the IDs or listening on any channel gets an eavesdropper nothing. The worker never sees the export.
- **Your approval, in the tab that holds the export.** Every copy needs **Allow copy**. Another page can ask too, but it can't make the report's tab show its code, so a mismatched code means: don't allow. One question is shown at a time; a question nobody answers is withdrawn after two minutes.
- **No impersonation.** The worker gives the private connection to the page that actually asked, and doesn't let a page take over another tab's ID.

The copy stays in this browser: nothing is uploaded or written to disk. While both tabs are open, each holds its own copy in memory; close the one you no longer need. Without SharedWorker support (e.g. some mobile browsers), tabs only hand links over.
- If the conversation or message is not in the loaded export, ChatLens says so instead of opening something else. **Load another export** in that message lets you load the right export (e.g. a newer one); the link then completes.
- If the linked message is one ChatLens folds into another bubble (a translation pair), that bubble is highlighted and a note explains why. If it is a message ChatLens doesn't display (e.g. an album placeholder), the nearest displayed message gets a dashed highlight and a note.
- Clicking a conversation in the sidebar records it in browser history, so Back returns to the previous conversation or linked message.

### Copying a link

Hover a message and click the 🔗 icon next to it ("Copy link to message"). The canonical URL is copied to the clipboard. Pasted into the address bar of the same tab, it jumps there without reloading; in a reload or another browser it opens the same message once the same export is loaded.

### Links from the Python analysis reports

[`tools/chatlens_links.py`](tools/chatlens_links.py) builds these URLs for findings produced by an analysis pipeline such as `skype_analyze.py` (findings with `message_key`, `skype_id`, `source_index`, `source_url`, …). It uses the original Skype IDs (`skype_id`), not the generated `m0000123` keys, so links don't depend on the pipeline's extraction order. It uses only the standard library and makes no network calls.

**Add links to existing outputs** (no re-analysis):

```bash
python tools/chatlens_links.py --findings out/findings.json --csv out/findings.csv --conversation-json conversation.json
```

This adds a `chatlens_url` field/column. Set the base URL to the address you open ChatLens at (same host, port, path and query): a link reuses an open ChatLens tab without reloading only if everything before the `#` matches. The helper writes the base URL the way the browser shows it (lower-case host, no default port, spaces as `%20`) and keeps other query parameters byte for byte, as ChatLens does when it updates its own URL. Use `--chatlens-base-url` (or the `CHATLENS_BASE_URL` environment variable) for a non-default ChatLens location, and `--chatlens-conversation-id` when the JSON contains several conversations.

**Integrate into `skype_analyze.py`** so `report.html` and `report.md` get a "View in ChatLens" link per finding, next to the existing `history.html#m…` link (which is kept as a fallback). Copy `tools/chatlens_links.py` next to `skype_analyze.py`, then:

```python
from chatlens_links import (
    add_cli_arguments, add_chatlens_links, finding_links_html,
    finding_links_markdown, resolve_conversation_id,
)

# 1. Argument parsing
add_cli_arguments(parser)  # --chatlens-base-url, --chatlens-conversation-id

# 2. After loading the conversation JSON and the findings
#    (also on the --report-only path: this is pure string building, no API calls)
conversation_id = resolve_conversation_id(conversation_json, args.chatlens_conversation_id)
add_chatlens_links(findings, conversation_id, args.chatlens_base_url)

# 3. When rendering each finding
html_links = finding_links_html(finding)          # report.html
markdown_links = finding_links_markdown(finding)  # report.md
```

**Coming from SkypeLens?** The project was renamed, and `tools/skypelens_links.py` stays as an alias of `chatlens_links.py`, so existing `from skypelens_links import …` code keeps working with its old function names and `args.skypelens_*` attributes. It works as `skypelens_links` (with `tools/` on the path) and as `tools.skypelens_links` from the repository root; copy both files if you copy it elsewhere. Both spellings of the command-line flags and of the `*_BASE_URL` environment variable are accepted, and reports that stored `skypelens_url` still render. Reports made before the rename still open their links in a tab named `skypelens`, which ChatLens treats like `chatlens`. Switch to the new names when convenient: new reports use `chatlens`.

Write `chatlens_url` to `findings.json`/`findings.csv` too if you want it there. `resolve_conversation_id` accepts a full export, an extracted single-conversation JSON, a bare conversation object or a list of messages (via their `conversationid` field).

**Clicking through findings without re-uploading.** In `report.html`, every "View in ChatLens" link opens in the same browser tab, named `chatlens`:

1. The first click opens that tab. Load the export there once. If another ChatLens tab already has it loaded (say, one you opened yourself), allow the copy in that tab instead (see above).
2. Every later click goes back to that tab and only changes the part after `#`, so ChatLens jumps to the new message immediately, without reloading or asking for the export again. Clicking the same finding again after scrolling away jumps back to it too, where the browser supports the [Navigation API](https://developer.mozilla.org/docs/Web/API/Navigation_API) (current Chrome, Edge, Firefox and Safari).

For this to work:
- Report links can't send you to a ChatLens tab you opened yourself: browsers only let a page reuse a tab it opened. That's why the report's own tab takes a copy of the export instead.
- The links must not have `rel="noopener"` or `rel="noreferrer"` (the helper leaves them out); either makes every click open a new tab.
- `report.md` viewers can't target a named tab, so Markdown links open a new tab each time. If another ChatLens tab has the export loaded, the new tab hands the link over to it.

**Only point report links at a ChatLens you trust.** Without `noopener`, the tab a report link opens keeps a reference to the report's tab (`window.opener`). The page at the base URL can't read the report (it is a different origin), but it could redirect the report's tab elsewhere. Use your own ChatLens: a local `bun run dev`, or your own GitHub Pages deployment. ChatLens can't drop that reference itself; when it does, browsers stop reusing its tab.

The URL format is pinned by [`tools/deep_link_contract.json`](tools/deep_link_contract.json): the Python tests (`python -m unittest discover tools`) check the helper produces exactly those URLs, and the ChatLens tests check it parses them back to the same IDs and builds the same URL before the `#`.

[`e2e/reportLinks.spec.ts`](e2e/reportLinks.spec.ts) checks the whole flow in real Chromium and Firefox. It opens a synthetic `report.html` from the filesystem, clicks its first link, and loads a synthetic export in the tab that opens. Each later click (including one after picking a conversation in the sidebar, and one on the same finding after scrolling away) must land in that same tab and show its message, without reloading the tab or asking for the export again. [`e2e/exportCopy.spec.ts`](e2e/exportCopy.spec.ts) loads the export in a tab opened by hand instead. It checks:

- the report's tab copies the export from there once allowed, and media files (images, attachments) arrive with the same names, sizes, types and bytes, and still display and download;
- declining, a failed copy, a newer link from another tab and a link no tab has are all handled;
- a link that opens a new tab each time only hands the link over.

`CHATLENS_E2E_PREVIEW=1 bun run test:e2e -g "once allowed|newer link|reuse one"` runs those flows against the production build.

## 📦 Installation

### Prerequisites

- [Bun](https://bun.sh) (recommended) or Node.js 18+

### Setup

```
# Clone the repository
git clone https://github.com/sVathis/chatlens.git
cd chatlens

# Install dependencies
bun install

# Start development server
bun run dev

# Build for production
bun run build

# Run tests / lint
bun run test
bun run lint

# Tests for the server library (they need Bun: the server uses its SQLite)
bun run test:server

# Browser tests (Chromium and Firefox; downloads the browsers once)
bunx playwright install chromium firefox
bun run test:e2e

# Python tests for the report-link helper in tools/
python -m unittest discover tools -v
```

GitHub Actions runs all of these (lint, `bun run test`, `bun run test:server`, build, the Python tests and the browser tests) on every pull request and on pushes to `main`; see [`.github/workflows/ci.yml`](.github/workflows/ci.yml). It does not gate the GitHub Pages deploy. If the browser tests fail there, the run uploads the Playwright report and traces as an artifact.

### Accessing the App

- **Development**: http://localhost:5173
- **Production**: Build files in `dist/` directory

### The server library (work in progress)

ChatLens can also run behind a small server that keeps archives on disk, so an export is imported once and the same library is there from any browser on your network. This is being built in steps: **the server, reading from it, importing Skype and Viber exports, a Docker image, and contact pictures kept by the server are done; Gmail is not yet.**

#### With Docker

The simplest way to run it is the container: one image with the app and the server, your exports mounted read-only, and one volume for the library.

1. Put your exports where the container can be given them: a folder of Skype exports (each a folder with `messages.json` and `media/`) and a folder of Viber exports (each a folder with `viber_export.json` and `media/`).
2. Copy `.env.example` to `.env` and set those folders in it:

   ```
   CHATLENS_SKYPE_EXPORTS=/path/to/skype-exports
   CHATLENS_VIBER_EXPORTS=/path/to/viber-exports
   CHATLENS_GMAIL_EXPORTS=/path/to/an-empty-folder
   ```

   **All three folders must exist** before you start it (the Gmail one can be empty). A folder that isn't there stops the start with an error, so a mistyped path or a network drive that isn't mounted can't pass for a folder with no exports.

   The same file says who can reach ChatLens. `.env.example` sets `CHATLENS_BIND_IP=0.0.0.0`: every device on your network. **There is no login, so whoever can reach it can read every archive, import exports and delete archives.** For this machine only, set `CHATLENS_BIND_IP=127.0.0.1`, which is also what you get with no `.env` at all.

3. Build and start it:

   ```bash
   docker compose up -d --build
   ```

4. Open `http://<this machine's address>:4180` from any browser on your network, and import from the **Library** screen.

What [`docker-compose.yml`](docker-compose.yml) sets up:

| | |
|---|---|
| Exports | `/sources/skype`, `/sources/viber` and `/sources/gmail`, mounted **read-only**. Gmail's is reserved: listed, not read |
| Findings | `/findings`, mounted **read-only** from `CHATLENS_FINDINGS` (`./exports/findings` when unset, made empty if it isn't there). Optional: see **Findings from an analysis** |
| Library | The `chatlens-data` volume at `/data`: the database and the media copied into it. `docker compose down` keeps it; `docker compose down --volumes` deletes it |
| Port | `4180` (`CHATLENS_PORT`), published on the address in `CHATLENS_BIND_IP`: `0.0.0.0` for your whole network, `127.0.0.1` (the default when unset) for this machine only, or one address of the machine |
| Limits | The server runs as an unprivileged user, the container's own files are read-only, and it has no extra capabilities. It can write to `/data` and nowhere else |

Things to know:

- **Opening it by name.** The server answers to an IP address, but not to a name unless told, and inside a container it can't know the machine's name. To use `http://nas.local:4180`, set `CHATLENS_ALLOWED_HOSTS=nas.local` in `.env`. This is not a login: it only keeps other websites from reaching ChatLens through your browser.
- **Keep private files out of the build.** Building sends only the app's own source to Docker (`.dockerignore` lists what, and leaves everything else out), so exports or a library's data kept in this folder under any name never reach the builder or an image layer. They are only ever mounted.
- **Reading your exports.** The server runs as user ID 1000. If your export folders can't be read by others, add `user: "<your uid>:<your gid>"` to the service in `docker-compose.yml`; the `chatlens-data` volume must then be writable by that user too.
- **Updating.** `git pull`, then `docker compose up -d --build`. The library stays in its volume.
- **Backing up.** The library is the `/data` volume, whole: `chatlens.db` and `media/`. Stop the container before copying it.
- The image is built on your machine from this repository; it isn't published anywhere.

#### Without Docker

```
# The server: the library's API, and the built app if there is a dist/ folder.
# The source folders are where it looks for exports to import; it only reads them.
CHATLENS_SOURCE_SKYPE=/path/to/skype-exports CHATLENS_SOURCE_VIBER=/path/to/viber-exports bun run server

# In development, the dev server beside it, passing /api on to the server
CHATLENS_API=http://127.0.0.1:4180 bun run dev
```

The server is configured from the environment:

| Variable | Meaning | Default |
|---|---|---|
| `CHATLENS_DATA` | Folder for the database (`chatlens.db`) and the copied media | `./data` |
| `CHATLENS_SOURCE_SKYPE` | Folder with Skype exports to import (each a folder with `messages.json` and `media/`) | none: nothing to import |
| `CHATLENS_SOURCE_VIBER` | Folder with Viber exports to import (each a folder with `viber_export.json` and `media/`) | none: nothing to import |
| `CHATLENS_SOURCE_GMAIL` | Reserved for Gmail (Google Takeout). Listed in the Library screen, but nothing in it is read yet | none |
| `CHATLENS_FINDINGS` | Folder with the findings of analyses made outside ChatLens (each run a folder with a `findings.json`; see **Findings from an analysis**). Only read | none: no findings |
| `CHATLENS_STATIC` | The built app to serve | `./dist`, if it exists |
| `CHATLENS_HOST` | Address to listen on | `0.0.0.0` (the whole network) |
| `CHATLENS_ALLOWED_HOSTS` | Names the server answers to, comma-separated, beyond its IP addresses, `localhost` and the machine's own name (and `name.local`). `*` answers to any name | none |
| `CHATLENS_MCP_TOKEN` | Turns on the read-only MCP endpoint at `/mcp` (see **Asking an assistant (MCP)**); every request to it must carry this token. 32 characters or more | none: off |
| `PORT` | Port | `4180` |

**The server has no login.** Anyone who can reach its address can read every archive in the library, and import or remove archives, so run it only on a network you trust, or set `CHATLENS_HOST=127.0.0.1` to keep it to this machine. A request that changes the library must come from the ChatLens page itself, so another website open in your browser can't import or remove anything. The MCP endpoint for assistants is the one part with a lock of its own: it is off unless given a token, and asks for it with every request (see **Asking an assistant (MCP)**).

The server only answers when it is addressed by an IP address, `localhost` or the machine's own name. That stops a website from reaching it through a domain name of its own that it has pointed at your server (DNS rebinding). If you reach ChatLens by another name, say one your router gives it, list it in `CHATLENS_ALLOWED_HOSTS`; otherwise the server answers 403.

#### Importing

Importing is by hand, from the **Library** screen (the books icon above the conversation list). It lists the exports found in the source folders (the folder itself, or folders up to two levels inside it) and the archives already imported, each with its import history. **Rescan** lists the folders again.

Pressing **Import** first shows what would happen, and nothing is written until you confirm:

- **Skype** exports are stored once. The same export (same account and export date) is recognised and skipped, wherever it is. A later export of the same account becomes an archive of its own.
- **Viber** exports of the same account (told by the owner's phone number) are merged into one archive:
  - messages only the newer export has are added;
  - a message both have is taken from the newer export (it may have been edited), unless the two exports give it times more than 5 seconds apart: then it may not be the same message, and the archive's is left as it is;
  - **a message the newer export no longer has is kept.** Viber can only export what is still on the PC, so nothing is lost by importing a later, shorter export;
  - an original media file replaces a thumbnail, never the other way round, and media a kept message uses is never replaced;
  - names, numbers and chat titles follow the newer export.
- A Viber export is only merged when it is safe to. Otherwise the merge is refused, nothing is changed, and the export can be stored as a separate archive instead:
  - **an export older than what the archive already has** would put older versions of messages, names and files over newer ones. Import exports oldest first;
  - an export without a date (or an archive without one) can't be placed in order;
  - if more than 1% of the messages both have carry times over 5 seconds apart, Viber's database was probably rebuilt and the same numbers now name other messages.
- A file is replaced only when its contents differ (by SHA-256, not just its size).
- A Viber export that doesn't say whose it is (no owner number) is always stored as an archive of its own.

An import is all or nothing: if it fails, the library is as it was. The exports in the source folders are never changed, and nothing in them is reached through a symbolic link. Two imports asked for at once run one after the other.

What you confirm is what runs. If the export or the library changes between the preview and your confirmation (another browser imported or removed something, the export's file was replaced, a media file was added, removed or rewritten), the import is refused and you are asked to look at the preview again. A media file is told by its name, size and time of writing; its bytes are not read for this.

If the server stops in the middle of an import, the library is as it was before it, and the files that import had copied are cleared away the next time the server starts. That tidying only ever looks inside media folders the library made itself, which it marks with a `.chatlens-media` file holding the library's own ID. Any other folder under `media/` is left exactly as it is, whatever it is called.

**Run one server per data folder.** Imports and removals are kept in order by the server process, and a starting server tidies the media folder on the assumption that no other server is using it. Two servers on the same `CHATLENS_DATA` could remove each other's files.

**Remove** on an archive asks first, then deletes its messages and media from the library. The export it came from is not touched, and pictures chosen for contacts are kept.

How it behaves:

- When the page is served by a ChatLens server, it opens the library instead of the upload screen: the most recently changed archive, or the one a link points into. With several archives, a picker above the conversation list switches between them.
- An archive's conversations are listed at once; a conversation's messages are read when you open it. Pictures, videos and files are shown straight from the server.
- Links (`#conversationId=…&messageId=…`) are unchanged, and need no export to be loaded first: any tab opens them from the library. ChatLens opens the archive that has the linked message, which matters when two exports of the same account share a conversation but not every message, and switches archives for a later link if it has to.
- Choosing an archive in the picker comes before any link: the link is dropped from the address bar and the chosen archive stays on screen. If an archive can't be opened, the one you were looking at stays and a notice offers to try again.
- **Contact pictures are kept by the server**, with the library: a picture you choose for someone shows in every browser that opens the library, and stays when an archive is removed (the same person can be in several). The server keeps PNG, JPEG, GIF, WebP, AVIF and BMP pictures of 5 MB or less, going by the signature each such file starts with (it does not decode the picture; the browser has, before sending it); anything else is shown only until the page closes, and ChatLens says so. If the server can't be reached when the page loads, the pictures are asked for again a little later, as you move about. A picture under a key that is only good for one page (a Viber export that doesn't say whose it is) is never sent to the server. Pictures chosen before, in a browser's own storage, are not moved to the server: choose them again.
- Another browser sees a new or changed picture the next time it loads the page.
- The GitHub Pages site, and `bun run dev` on its own, have no server and work exactly as before: pictures stay in the browser.

#### Searching the library

The server keeps a search index of what every message says, so messages can be found across conversations and archives, Skype and Viber alike. The viewer doesn't use it yet (its own search still reads the open conversation); it is an API for now, and what other tools will ask.

`GET /api/search` lists matching messages, newest first:

| Parameter | Limits the search to |
|---|---|
| `q` | messages with every one of these words, in any order; part of a word counts. Words between double quotes are found together, as written. Upper and lower case and accents don't matter (`ποδηλατο` finds `Ποδήλατο`, `cafe` finds `café`) |
| `person` | messages this person sent, in any chat (a `key` from `/api/people`) |
| `with` | the chat between you and this person, both sides (a `key` from `/api/people`) |
| `mine` | `true`: your own messages; `false`: other people's |
| `archive`, `conversation` | one archive (its number), one conversation (its ID, as links carry it) |
| `after`, `before` | a stretch of time: a date (`2026-03-01`, taken as UTC) or a full ISO time; `after` includes its moment, `before` doesn't |
| `limit`, `offset` | which matches to return: 20 unless said, 100 at most |

Without `q`, every message the other limits allow is listed, which is how to read what one person wrote in a given month. The answer has `total` (how many match in all) and `hits`, each with the archive, the conversation and its title, the message's ID, time, sender (`senderName`, `personKey`, `isOwner`), its `text`, and `link`: the `#conversationId=…&messageId=…` that opens it in ChatLens. A long message gives the part around the first word found (`textCut`).

`GET /api/people` lists the people who sent messages, those with the most first, each with a `key`, name, number, message count and the archives they are in. `q` keeps those whose name, number or key has it; `archive` keeps to one archive.

- **One person in several archives.** A `key` is the same one contact pictures are kept under: a Viber contact's phone number (`viber:tel:+…`), so the same person is found in every Viber archive that has their number; a Skype person's Skype ID. Nothing in the exports says that a Skype account and a Viber number are the same person, so those are two keys.
- **What is searched** is what the viewer shows for a message, as text: what it says, a caption, a file's name, a link's title and address, a contact card. A message is also found by the message it quotes, by its earlier wordings (Viber edits) and by a tooltip (a call record's other name for someone); `foundIn` then gives that text. Unlike the viewer's search, the sender's name is not searched: use `person`.
- **One hit per shown message.** Records the viewer folds into a message (a Viber edit record, a Skype translation) are part of that message's hit, under the ID its link opens. Emoji-only conversations (Skype's call reactions) are not indexed.
- **Kept in step.** The index is written with each import, in the same transaction, and goes with an archive that is removed. Archives imported before there was an index get theirs when the server next starts, a few seconds for each hundred thousand messages; until then a search answers `"indexing": true` and may miss their messages. The index holds nothing of its own: it is worked out from the stored messages, and adds roughly half again to the size of the database.
- The search is a read like the rest of the API, and as open: see **The server has no login** above.

#### Asking an assistant (MCP)

The server can also answer an assistant (Claude, or any other that speaks MCP, the Model Context Protocol), so you can ask it about your archives in plain words: "what did Alice say about the bicycle last spring?", "find the message where we agreed on the date, and show me what came before it". The assistant looks things up with the search index above and reads the messages around what it finds.

It is off unless you give a token. Make one and set it as `CHATLENS_MCP_TOKEN` (in `.env` for Docker), then restart the server:

```bash
openssl rand -hex 32
```

The endpoint is `http://<server>:4180/mcp`, and every request must carry the token as `Authorization: Bearer <token>`; without it the answer is 401. For Claude Code:

```bash
claude mcp add --transport http chatlens http://127.0.0.1:4180/mcp --header "Authorization: Bearer <token>"
```

Any other client that speaks MCP's Streamable HTTP transport and can send a header works the same way.

The assistant gets these tools, and no others:

| Tool | What it gives |
|---|---|
| `list_archives` | the archives, each with its ID, source, label, owner, export date and size |
| `list_people` | the people who sent messages, with the `key` the other tools take (as `/api/people`) |
| `list_conversations` | the conversations, the most recently active first; by title, by archive, or the chats with one person |
| `search_messages` | `/api/search`, with every one of its limits (`query`, `person`, `chatWith`, `mine`, `archiveId`, `conversationId`, `after`, `before`, `limit`, `offset`) |
| `read_messages` | a conversation's messages in order, oldest first: around a message, from a position or a time on, or the newest, up to 200 at a time. A record ChatLens shows as part of another message (a Viber edit record, a Skype translation's other half) stands for that message, as its link does, and `shownAs` names it |
| `list_findings` | `/api/findings`: what an analysis marked in messages, the gravest first, by who wrote the message and with every other limit it has (see **Findings from an analysis**) |
| `list_finding_runs` | the analysis runs the library holds, so the assistant can tell "nothing was found" from "this was never analysed" |

- **Read-only.** No tool imports, removes or changes anything, and the tools read through a database connection of their own that SQLite opens read-only.
- **The same IDs as links.** Every message comes with its archive, conversation and message IDs and its `link` (`#conversationId=…&messageId=…`), so the assistant can give you links that open the message in ChatLens, and what it finds can be matched with anything else keyed by those IDs.
- **While the index is being made** (after an upgrade that changes it, until the server has indexed every archive again), `read_messages` and `list_conversations` answer `"indexing": true`, and an archive's messages may be missing from them. A conversation whose messages couldn't be read for the index (the server's log says why) is read as `"notIndexed": true`, with no messages.
- **What the assistant reads leaves the server.** Messages a tool returns go to the assistant, and from it to whoever runs its model. Turn the endpoint on only for an assistant you would show those messages to.
- **The token is the only lock.** It is sent with every request, over plain HTTP unless you put the server behind HTTPS, so anyone who can watch your network can read it (as they can read everything else the server sends). Keep it out of shared files, and make a new one if it gets out. The server won't start with a token under 32 characters. A request from a web page (one with an `Origin` header naming another site) is refused even with the token.

#### Findings from an analysis

ChatLens judges nothing itself. The [chatlens-analysis](https://github.com/sVathis/chatlens-analysis) tools do: they read one conversation, ask a language model about one person's messages in it, and write a `findings.json` (which messages, a category such as `threat` or `direct_insult`, a severity, the words in question and a reason). The server can read those files, so findings can be asked for across analyses and by who wrote the message, and an assistant can answer "what insulting things did Alice write?" from them instead of reading every message itself.

Give the server the folder the analyses are in, as `CHATLENS_FINDINGS` (in `.env` for Docker). Each run is a folder with a `findings.json`, the folder itself or up to two levels inside it:

```
findings/
  viber-analysis-22/findings.json
  skype-analysis-1/findings.json
```

- **The Findings screen.** With findings on the server, the flag button at the top of the conversation list opens them: the gravest first, each with the words in question, the analysis' reason and what it says may speak against it. They can be narrowed by analysis, category, severity, whose messages they are about and words in the quote or the reason. **Open message** goes to the message in the viewer, opening the archive that has it if another is on screen; a finding whose message no archive has says so instead. **Read again** has the server look in its folder now.
- **Marks on messages.** In a conversation, a message that has a finding gets a small flag at the far side of its row and a thin line down its own side, coloured by its gravest finding (red, orange, yellow). The flag opens what the analysis said. Both are laid over the row and take no room, so every message is where it would be without them. The screen's **Whose messages** choice holds for the marks too, and is kept in the browser: with "Other people's", your own messages are neither listed nor marked.
- **One switch for the marks.** "Mark messages that have a finding", at the top of the Findings screen, turns them all on or off, and the choice is kept in the browser. Off means off: nothing is drawn or added to the page, and the server isn't asked about the conversation, so it looks exactly as its app shows it, for a screenshot. Marks are on until you turn them off.
- **The folder is where findings live.** The server reads it when it starts and every five minutes after, and never writes there. A run whose file (or its `summary.json`) changed is read again and replaces what was kept of it; a run whose file is gone is removed. When the folder itself isn't there or is empty (a drive that isn't mounted, or the empty folder Docker makes in its place) nothing is changed, and neither is what was kept from a folder inside it that can't be read. So to remove the last run, leave something else in the folder, such as a `README`. To read it at once, without waiting: `curl -X POST -H "X-ChatLens: 1" http://127.0.0.1:4180/api/findings/scan`.
- **A finding is matched to its message by the IDs links use**: the conversation and message ID it carries (a Skype finding has the conversation in its ChatLens link, so run the analysis with `--chatlens-url`; without one, the message's own ID is used when only one conversation has it). The match is made when findings are asked for, so it doesn't matter whether the archive or the findings came first, and a finding whose message isn't in the library is still listed, with `"inLibrary": false`.
- **`GET /api/findings`** lists them, the gravest first (severity, then category, then confidence, then time). Each has its `category`, `severity`, `confidence`, `quote`, `reason` and `caveat`, and, when the library has the message, its archive, conversation, `messageId`, the sender's `personKey` and the `link` that opens it. `total`, `bySeverity` and `byCategory` count everything that matches.

  | Parameter | Meaning |
  |---|---|
  | `person` | Only findings about messages this person sent (a key from `/api/people`) |
  | `mine` | `true`: only the owner's own messages; `false`: only other people's |
  | `archive`, `conversation`, `run` | Only this archive, this conversation, this analysis run |
  | `category`, `severity` | Only these; several with commas (`severity=high,medium`) |
  | `confidence` | At least this sure: `high`, `medium` or `low` |
  | `q` | Words to find in the quote or the reason; case and accents don't matter |
  | `after`, `before` | A date or an ISO time |
  | `order` | `severity` (unless said), `newest` or `oldest` |
  | `limit`, `offset` | Which of the matches to return (30 unless said, 200 at most) |

  `GET /api/findings/runs` lists the runs: what has been analysed at all. The Findings screen and the assistant's tools both read these.
- **Findings are a model's opinion.** The labels are the analysis' own, for a person to check against the message and what was said around it. They are not statements of fact, and an analysis covers only the conversation and the person it was run for: no findings about someone can mean nobody analysed their messages.
- **Findings are private.** They quote your messages. Keep the folder where you keep your exports, not in a git repository, and remember that whoever can reach the server can read them, as they can read the messages.

## 🧩 How the code is organised

ChatLens works on a source-neutral model, so more chat apps than Skype can be added. Skype is the first.

- [`src/model/chat.ts`](src/model/chat.ts) defines `ChatExport` (a loaded export: its source, owner, conversations and media files) and `ChatConversation` (an ID, a title, the time of its newest message and its messages, newest first, plus, where the source says so, whether it is a chat with one person, a group or a service account, and how many people a group has). It is plain data, so an export can be copied between tabs. The conversation list shows the kind and member count next to each name. A conversation can also be flagged **emoji-only**, which the list keeps together under one collapsed row, and can carry **reactions** (emoji, counted, by message ID), which the viewer shows under that message. For Skype, the little threads it records for emoji sent during a call are detected, and their emoji are shown as reactions on the call in the chat with that person; each thread stays available in the collapsed row.
- A **source adapter** in `src/sources/<source>/` is the only code that knows an app's own format. It implements `SourceAdapter` ([`src/sources/types.ts`](src/sources/types.ts)): recognise and load an upload, show a conversation's messages, write the one-line preview for the conversation list, and find attachments. Messages stay in the source's own format inside `ChatConversation.messages`.
- [`src/sources/index.ts`](src/sources/index.ts) lists the adapters and picks the right one for an upload. An adapter must only claim exports that are really its own, since the first one that does wins.
- An adapter hands over each conversation's messages **newest first**, whatever order its export uses (the Skype adapter reverses a list written the other way round), because the viewer starts at the newest message and loads older ones as you scroll up.
- The messages an adapter shows are HTML, and **`processForDisplay`** (in `src/sources/index.ts`) is where they are made safe: it sanitizes them with an allowlist (`src/utils/sanitizeHtml.ts`), so no adapter has to be trusted to do it. An adapter should still escape plain text it puts into the HTML.
- Everything else (the conversation list, message list, search, deep links, tab sharing) uses the model and `ProcessedMessage`, and never looks inside a source's messages.
- Where an export comes from is behind **`ArchiveStore`** ([`src/storage/types.ts`](src/storage/types.ts)), with two backends: `MemoryArchiveStore` holds an upload for as long as the page is open, and `ServerArchiveStore` reads the library a ChatLens server keeps. The server backend also reads the findings of analyses (`ArchiveStore.findings`), which the Findings screen ([`FindingsScreen.tsx`](src/components/Layout/FindingsScreen.tsx)) lists and the message list marks messages from ([`FindingMark.tsx`](src/components/Message/FindingMark.tsx), behind the switch kept in [`findingsStore.ts`](src/store/findingsStore.ts)). Which one is active is decided once at start-up (`connectArchiveStore`, by asking `api/health`); an archive's ID says which backend holds it (`getStoreForArchive`), so an upload works the same with a server present. A library archive is listed without its messages (`ChatConversation.pending`), and the message store reads a conversation when it is opened.
- The **server** is in [`server/`](server/) and runs in Bun: `db.ts` (the SQLite schema), `library.ts` (storing, reading and removing archives; media is copied into the data folder under names the server chooses, so nothing from an export shapes a path), `sources.ts` (finding exports in the source folders; a path from a request is only ever compared with what a scan finds), `importer.ts` (reading an export with the app's own loaders, the import log, and writing a Viber merge), `avatars.ts` (contact pictures, kept in the database and told from their bytes), `search.ts` (the search index and the queries over it, the same for every source), `findings.ts` (reading the findings folder, and matching each finding to its message when findings are asked for), `mcp.ts` (the read-only MCP endpoint over those queries), `http.ts` (the API and the built app) and `main.ts`. It keeps messages in their source's own format. The one thing that looks inside them is the Viber merge, and its rules live with the Viber adapter in [`src/sources/viber/merge.ts`](src/sources/viber/merge.ts). The search index never looks inside either: it asks the source's adapter to show each conversation, as the viewer does, and reads the result as text ([`src/utils/plainText.ts`](src/utils/plainText.ts)). There is no DOM on the server, so the Skype adapter gives a message's text there instead of sanitized HTML.

- Beyond text, a displayed message (`ProcessedMessage`, [`src/types/messages.ts`](src/types/messages.ts)) can carry a **caption**, a **quote**, an **attachment** (a voice message or file from the export), a **link** preview, a **location**, a **contact card** and **edited**/**forwarded** marks. They are optional, so a source that has none of them (Skype) is unaffected. `processForDisplay` also sanitizes `caption` and keeps a `link` only if it is an `http(s)` address.

The adapters are [`src/sources/skype/`](src/sources/skype/) and [`src/sources/viber/`](src/sources/viber/). The Viber one keeps its messages as plain data with IDs as text and names looked up at load time, builds reactions from both places the export has them (`reactions.ts`), turns Viber's text formatting into HTML (`text.ts`), and keys media by its path in the export folder, compared in composed Unicode form so a name spelled differently by the file system still matches (`load.ts`, `media.ts`). Its tests use the exporter's own synthetic sample, copied to [`src/__tests__/fixtures/viberSample.json`](src/__tests__/fixtures/viberSample.json); keep it in step with `ViberPC-Export/tests/fixtures/viber_export_sample.json` when the format changes. A source's **look** (`src/look/index.ts`) is a set of colours and a few layout switches that components read through `useLook()`, so a source gets its own appearance without its own copy of every component; Viber and Skype also bring a palette that replaces Mantine's blue (`App.tsx`). The Skype look's message and date rows are `SkypeMessageBubble.tsx` and `SkypeDateRow.tsx`; the pictures chosen for contacts are in `src/look/avatarStore.ts`. To support another app, add a folder with an adapter, register it in `src/sources/index.ts` and add its ID to `SourceId`.

## 🤝 Contributing

Contributions welcome! Please open an issue first to discuss major changes.
