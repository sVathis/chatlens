import { Box, Paper, Popover, Stack, Text } from "@mantine/core";
import {
  IconArrowBackUp,
  IconHeart,
  IconPhoneFilled,
} from "@tabler/icons-react";
import { useState } from "react";
import { avatarColor } from "../../look/avatar";
import { viberLook as look } from "../../look";
import {
  VIBER_CALL_ICON,
  VIBER_CALL_PILL,
  VIBER_MISSED_CALL_ICON,
  VIBER_MISSED_CALL_PILL,
  formatViberClock,
  VIBER_FONT,
  VIBER_META_COLOR,
  formatViberDateTime,
  formatViberFullTime,
} from "../../look/viber";
import { MESSAGE_TEXT_STYLE } from "../../constants/messageBubble";
import { highlightSearchMatch } from "../../utils/messageSearch";
import { AttachmentContent } from "./AttachmentContent";
import { ContactAvatar } from "./ContactAvatar";
import { usePersonAvatarKey } from "../../look/avatarKeys";
import { CopyMessageLinkButton } from "./CopyMessageLinkButton";
import { MediaMessage } from "./MediaMessage";
import type { MessageBubbleProps } from "./MessageBubble";
import { ContactLine, ForwardedNote, LinkCard, LocationLine } from "./MessageParts";
import { ViberQuote } from "./ViberQuote";
import { ReactionChips } from "./ReactionChips";
import type { Reaction } from "../../model/chat";
import type { ProcessedMessage } from "../../types/messages";
import { DateTimeText } from "./MessageParts";

const AVATAR_SIZE = 32;
const TEXT_STYLE = { ...MESSAGE_TEXT_STYLE, fontSize: 16, lineHeight: "24px", wordSpacing: "normal" };

/**
 * "Edited" on a message whose edits the export recorded one by one: a button that lists
 * them, each with when it was made and what the message then said. Viber shows only the
 * last wording; an archive keeps the others within reach.
 */
function EditHistory({ edits }: { edits: NonNullable<ProcessedMessage["edits"]> }) {
  const times = edits.length === 1 ? "once" : `${edits.length} times`;
  const [opened, setOpened] = useState(false);
  return (
    <Popover position="top-end" width={420} shadow="md" withArrow opened={opened} onChange={setOpened}>
      <Popover.Target>
        <button
          type="button"
          className="viber-edited-button"
          data-edited
          data-edit-count={edits.length}
          aria-expanded={opened}
          onClick={() => setOpened((open) => !open)}
          // The focus stays on the button, so Escape is heard here
          onKeyDown={(event) => {
            if (event.key === "Escape" && opened) {
              event.stopPropagation();
              setOpened(false);
            }
          }}
          title={`Edited ${times}: show each edit`}
        >
          Edited
        </button>
      </Popover.Target>
      <Popover.Dropdown data-edit-history style={{ maxWidth: "calc(100vw - 24px)", fontFamily: VIBER_FONT }}>
        <Text fz={13} fw={600} mb={6}>
          Edited {times}
        </Text>
        <Stack gap={8} style={{ maxHeight: 320, overflowY: "auto" }}>
          {edits.map((edit, index) => (
            <div key={index} data-edit-version>
              <Text fz={12} style={{ color: VIBER_META_COLOR }} title={formatViberFullTime(edit.timestamp)}>
                {formatViberDateTime(edit.timestamp)}
                {index === edits.length - 1 ? " (as shown)" : ""}
              </Text>
              <Text fz={14} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {edit.text}
              </Text>
            </div>
          ))}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/**
 * The time at the bottom right of a bubble, like Viber's: "Edited 2:32 PM", with a reply
 * arrow on a message that replies to another. The full date is on hover.
 */
function BubbleTime({
  timestamp,
  edited,
  edits,
  reply,
  onPhoto = false,
}: {
  timestamp: string;
  edited?: boolean;
  edits?: ProcessedMessage["edits"];
  reply?: boolean;
  /**
   * On the bottom right of a photo, as Viber puts it: white, on a dark chip so it can be
   * read on a light photo too (Viber's shadow alone is lost on a white page).
   */
  onPhoto?: boolean;
}) {
  return (
    <Text
      fz={13}
      mt={onPhoto ? 0 : 4}
      ta="right"
      data-bubble-time
      {...(onPhoto ? { "data-on-photo": true } : {})}
      title={formatViberFullTime(timestamp)}
      // Wraps between "Edited", the date and the time in a bubble too narrow for one line
      style={
        onPhoto
          ? {
              display: "inline-block",
              lineHeight: "18px",
              color: "#ffffff",
              background: "rgba(0, 0, 0, 0.5)",
              borderRadius: 10,
              padding: "1px 8px",
              pointerEvents: "auto",
            }
          : { lineHeight: "18px", color: VIBER_META_COLOR }
      }
    >
      {edits?.length ? (
        <>
          <EditHistory edits={edits} />{" "}
        </>
      ) : (
        edited && <span data-edited>Edited </span>
      )}
      <DateTimeText text={formatViberDateTime(timestamp)} />
      {reply && (
        <IconArrowBackUp
          size={15}
          stroke={1.6}
          aria-label="Reply"
          data-reply-mark
          style={{ verticalAlign: "-3px", marginLeft: 6 }}
        />
      )}
    </Text>
  );
}

/**
 * Viber's round heart button beside a bubble. ChatLens is a viewer, so it does nothing:
 * it is there for the look, hidden from screen readers.
 */
function HeartButton() {
  return (
    <Box
      aria-hidden
      data-viber-heart
      style={{
        width: 32,
        height: 32,
        flexShrink: 0,
        borderRadius: "50%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "light-dark(#ffffff, #2a2a2e)",
        border: "1px solid light-dark(#e4e4e4, #3a3a40)",
        boxShadow: "0 1px 2px rgba(0, 0, 0, 0.08)",
        color: "light-dark(#9a9a9a, #8a8a90)",
      }}
    >
      <IconHeart size={18} stroke={1.5} />
    </Box>
  );
}

/**
 * A system message or notice: a small grey pill in the middle of the chat, with its date
 * and time under its text. Viber shows none there, but each entry of an archive says when
 * it happened, and most of all one whose meaning the export doesn't give.
 */
function CenterPill({
  copyLink,
  html,
  timestamp,
  reactions,
}: {
  copyLink: React.ReactNode;
  html: string;
  timestamp: string;
  reactions?: Reaction[];
}) {
  const time = formatViberDateTime(timestamp);
  return (
    <Box ta="center" py={10} px={16} style={{ fontFamily: VIBER_FONT }}>
      <Box
        pos="relative"
        display="inline-block"
        px={14}
        py={5}
        maw="80%"
        data-center-pill
        title={formatViberFullTime(timestamp)}
        style={{ borderRadius: 16, background: "light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.08))" }}
      >
        <Text
          size="xs"
          fw={500}
          data-pill-text
          style={{ color: VIBER_META_COLOR }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
        {time && (
          <Text fz={11} lh="16px" data-pill-time style={{ color: VIBER_META_COLOR }}>
            <DateTimeText text={time} />
          </Text>
        )}
        {copyLink}
      </Box>
      {reactions && <ReactionChips reactions={reactions} />}
    </Box>
  );
}

/** Viber's camera for a video call: filled, like its phone. Tabler 3.17 has only the outline. */
function CameraFilled({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden data-call-icon="video">
      <rect x="2" y="6" width="13" height="12" rx="3" />
      <path d="M16.5 10.6l4.2-2.6a.85.85 0 0 1 1.3.72v6.56a.85.85 0 0 1-1.3.72l-4.2-2.6z" />
    </svg>
  );
}

/**
 * A call, drawn to match Viber for desktop: a grey bubble (red for a missed call) with
 * the call on the first line, an arrow for its direction and the time on the second, and
 * a round phone or camera badge at the right. It has no heart: Viber gives calls none.
 * Viber puts calls in the middle of the chat, and so does this unless the export names a
 * side.
 */
function CallPill({
  html,
  timestamp,
  call,
  isOwner,
  copyLink,
  reactions,
}: {
  html: string;
  timestamp: string;
  call?: ProcessedMessage["call"];
  isOwner: boolean;
  copyLink: (placement: "start" | "end") => React.ReactNode;
  reactions?: Reaction[];
}) {
  const side = call?.sided ? (isOwner ? "end" : "start") : "center";
  const missed = call?.missed === true;
  // The time alone, as Viber writes it; a click or tap shows the date too, for a phone has
  // no hover to show the tooltip, and over the call's words the tooltip is whom it was with
  const [fullTime, setFullTime] = useState(false);
  return (
    <Box
      ta={side === "center" ? "center" : side === "end" ? "right" : "left"}
      py={10}
      px={side === "center" ? 16 : 18}
      style={{ fontFamily: VIBER_FONT }}
    >
      <Box
        pos="relative"
        display="inline-flex"
        {...(side === "center" ? { "data-center-pill": true } : { "data-call-side": side })}
        data-viber-call
        {...(missed ? { "data-call-missed": true } : {})}
        title={formatViberFullTime(timestamp)}
        style={{
          alignItems: "center",
          gap: 16,
          maxWidth: "80%",
          padding: "13px 15px 13px 20px",
          borderRadius: 12,
          background: missed ? VIBER_MISSED_CALL_PILL : VIBER_CALL_PILL,
          color: "#ffffff",
          textAlign: "left",
        }}
      >
        <Box style={{ minWidth: 0 }}>
          <Text fz={16} lh="22px" c="#ffffff" dangerouslySetInnerHTML={{ __html: html }} />
          <Text fz={13} lh="18px" c="#ffffff" style={{ whiteSpace: fullTime ? "normal" : "nowrap" }}>
            {call?.direction && (
              // Viber's thin arrow: down and left for a call that came in, turned round for one made
              <svg
                width={13}
                height={13}
                viewBox="0 0 13 13"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.3}
                strokeLinecap="round"
                strokeLinejoin="round"
                role="img"
                aria-label={call.direction === "incoming" ? "Incoming" : "Outgoing"}
                data-call-direction={call.direction}
                style={{
                  verticalAlign: "-2px",
                  marginRight: 9,
                  transform: call.direction === "outgoing" ? "rotate(180deg)" : undefined,
                }}
              >
                <path d="M11.5 1.5L1.5 11.5M1.5 4.5v7h7" />
              </svg>
            )}
            <button
              type="button"
              data-call-time
              aria-pressed={fullTime}
              title={fullTime ? undefined : formatViberFullTime(timestamp)}
              onClick={() => setFullTime((shown) => !shown)}
              style={{
                padding: 0,
                border: 0,
                background: "none",
                color: "inherit",
                font: "inherit",
                textAlign: "inherit",
                cursor: "pointer",
              }}
            >
              {fullTime ? <DateTimeText text={formatViberDateTime(timestamp)} /> : formatViberClock(timestamp)}
            </button>
          </Text>
        </Box>
        <Box
          aria-hidden
          style={{
            width: 34,
            height: 34,
            flexShrink: 0,
            borderRadius: "50%",
            background: missed ? VIBER_MISSED_CALL_ICON : VIBER_CALL_ICON,
            color: "#ffffff",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {call?.video ? <CameraFilled size={20} /> : <IconPhoneFilled size={18} data-call-icon="phone" />}
        </Box>
        {/* On the owner's side the bubble ends at the edge of the chat: the link goes before it */}
        {copyLink(side === "end" ? "start" : "end")}
      </Box>
      {reactions && <ReactionChips reactions={reactions} align={side} />}
    </Box>
  );
}

/**
 * A message the way Viber for desktop shows it: white bubbles for other people and light
 * blue ones for the owner on the right, the time inside each bubble, Viber's round heart
 * button beside it, quotes with their author, and in group chats a coloured sender name
 * and the person's picture beside the last message of each run.
 */
export function ViberMessageBubble({
  message,
  showSender,
  showTimestamp,
  isRoleSwapped = false,
  userDisplayName = "You",
  searchQuery = "",
  isHighlighted = false,
  isGroup = false,
  onCopyLink,
}: MessageBubbleProps) {
  const isOwner = message.isOwner;
  const name = isRoleSwapped && !isOwner ? userDisplayName : message.displayName;
  const highlighted = searchQuery
    ? highlightSearchMatch(message.content, searchQuery)
    : message.content;

  const copyLink = (placement: "start" | "end" | "inline") =>
    onCopyLink ? (
      <CopyMessageLinkButton messageId={message.id} onCopy={onCopyLink} placement={placement} />
    ) : null;

  const avatarKey = usePersonAvatarKey(message.from);

  if (message.type === "system" || message.type === "notice") {
    return (
      <CenterPill
        html={highlighted}
        timestamp={message.timestamp}
        copyLink={copyLink("end")}
        reactions={message.reactions}
      />
    );
  }
  if (message.type === "call") {
    return (
      <CallPill
        html={highlighted}
        timestamp={message.timestamp}
        call={message.call}
        isOwner={isOwner}
        reactions={message.reactions}
        copyLink={copyLink}
      />
    );
  }

  const isSticker = message.type === "media" && message.sticker === true;
  const showAvatarColumn = isGroup && !isOwner;
  const color = avatarColor(message.from);
  const isMedia = message.type === "media" && !!message.mediaUrl;
  const quote = message.quote ? (
    <ViberQuote
      quote={message.quote}
      isOwner={isOwner}
      searchQuery={searchQuery}
      // In a bubble the panel sits 10px from its edges, inside the 14px of the text
      inset={isMedia ? 0 : 4}
    />
  ) : null;

  const text = (
    <Text
      c={isOwner ? look.ownText : look.otherText}
      style={TEXT_STYLE}
      dangerouslySetInnerHTML={{ __html: highlighted }}
    />
  );
  const body =
    message.attachment?.key !== undefined ? (
      <AttachmentContent
        attachment={{ ...message.attachment, key: message.attachment.key }}
        fallback={text}
      />
    ) : (
      text
    );

  const caption = message.caption ? (
    <Text
      mt={4}
      c={isOwner ? look.ownText : look.otherText}
      style={TEXT_STYLE}
      dangerouslySetInnerHTML={{ __html: message.caption }}
    />
  ) : null;
  const time = (
    <BubbleTime
      timestamp={message.timestamp}
      edited={message.edited}
      edits={message.edits}
      reply={!!message.quote}
    />
  );

  // A bubble as Viber draws one: white for other people, light blue for the owner
  const bubbleStyle = {
    maxWidth: "100%",
    width: "fit-content",
    minWidth: 0,
    position: "relative",
    color: isOwner ? look.ownText : look.otherText,
    borderRadius: look.bubbleRadius,
    border: isOwner ? "1px solid transparent" : "1px solid light-dark(#ebeaeb, #34343a)",
    ...(isHighlighted ? { outline: `2px solid ${look.accent}`, outlineOffset: "2px" } : {}),
  } as const;

  let content: React.ReactNode;
  const mediaUrl = isMedia ? message.mediaUrl : undefined;
  if (mediaUrl && !isSticker && (caption || quote || message.forwarded)) {
    // A photo or video with words of its own goes in a bubble, as Viber shows it: the
    // picture fills its top edge to edge with the time on it, and the words under it
    // wrap at its width (viber-media-fit in messageLooks.css). A bubble is at least
    // 200px wide, so the words of a small picture aren't squeezed into a column.
    content = (
      <Paper
        p={0}
        data-viber-media
        data-viber-media-bubble
        bg={isOwner ? look.ownBubble : look.otherBubble}
        style={{
          ...bubbleStyle,
          minWidth: 200,
          maxWidth: "min(400px, 100%)",
          overflow: "hidden",
        }}
      >
        {(message.forwarded || quote) && (
          <Box className="viber-media-fit" px={12} pt={8} pb={8}>
            {message.forwarded && <ForwardedNote />}
            {quote}
          </Box>
        )}
        <MediaMessage
          mediaId={mediaUrl}
          messageId={message.id}
          isOwner={isOwner}
          flush
          overlay={
            <BubbleTime
              timestamp={message.timestamp}
              edited={message.edited}
              edits={message.edits}
              reply={!!message.quote}
              onPhoto
            />
          }
        />
        {caption && (
          <Box className="viber-media-fit" px={12} pt={4} pb={10} data-viber-caption>
            {caption}
          </Box>
        )}
      </Paper>
    );
  } else if (mediaUrl) {
    content = (
      <Box pos="relative" maw="100%" data-viber-media>
        {message.forwarded && <ForwardedNote />}
        {quote && <Box maw={400}>{quote}</Box>}
        <MediaMessage
          mediaId={mediaUrl}
          messageId={message.id}
          isOwner={isOwner}
          sticker={isSticker}
        />
        {caption}
        {time}
      </Box>
    );
  } else {
    content = (
      <Paper
        px={14}
        pt={10}
        pb={8}
        data-viber-bubble
        bg={isOwner ? look.ownBubble : look.otherBubble}
        style={bubbleStyle}
      >
        {message.forwarded && <ForwardedNote />}
        {quote}
        {body}
        {message.link && <LinkCard link={message.link} />}
        {message.location && <LocationLine location={message.location} />}
        {message.contactCard && <ContactLine card={message.contactCard} />}
        {caption}
        {time}
      </Paper>
    );
  }

  return (
    <Box
      w="100%"
      pt={showSender ? 10 : 2}
      pb={2}
      px={18}
      data-viber-row
      className="viber-row"
      style={{ fontFamily: VIBER_FONT }}
    >
      <Box
        style={{
          display: "flex",
          gap: 8,
          alignItems: "flex-end",
          justifyContent: isOwner ? "flex-end" : "flex-start",
        }}
      >
        {showAvatarColumn &&
          (showTimestamp ? (
            <ContactAvatar id={avatarKey} name={name} size={AVATAR_SIZE} editable />
          ) : (
            <Box w={AVATAR_SIZE} style={{ flexShrink: 0 }} aria-hidden />
          ))}
        <Stack
          gap={0}
          align={isOwner ? "flex-end" : "flex-start"}
          // Its width is in messageLooks.css: a share of a wide pane, all of a narrow one
          className="viber-stack"
        >
          {!isOwner && showSender && isGroup && name && (
            <Text size="xs" fw={600} mb={3} ml={4} data-sender-name style={{ color }}>
              {name}
            </Text>
          )}
          <Box
            style={{
              display: "flex",
              gap: 8,
              alignItems: "center",
              flexDirection: isOwner ? "row-reverse" : "row",
              maxWidth: "100%",
            }}
          >
            <Box style={{ minWidth: 0, flex: "0 1 auto" }}>{content}</Box>
            {!isSticker && <HeartButton />}
            {/* Its own place after the heart, so the two never overlap */}
            {copyLink("inline")}
          </Box>
          {message.reactions && (
            <ReactionChips reactions={message.reactions} align={isOwner ? "end" : "start"} />
          )}
        </Stack>
      </Box>
    </Box>
  );
}
