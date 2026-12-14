import { Box, Paper, Stack, Text } from "@mantine/core";
import { IconArrowBackUp, IconHeart, IconPhone } from "@tabler/icons-react";
import { avatarColor } from "../../look/avatar";
import { viberLook as look } from "../../look";
import {
  VIBER_CALL_ICON,
  VIBER_CALL_PILL,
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
import { DateTimeText } from "./MessageParts";

const AVATAR_SIZE = 32;
const TEXT_STYLE = { ...MESSAGE_TEXT_STYLE, fontSize: 16, lineHeight: "24px", wordSpacing: "normal" };

/**
 * The time at the bottom right of a bubble, like Viber's: "Edited 2:32 PM", with a reply
 * arrow on a message that replies to another. The full date is on hover.
 */
function BubbleTime({
  timestamp,
  edited,
  reply,
}: {
  timestamp: string;
  edited?: boolean;
  reply?: boolean;
}) {
  return (
    <Text
      fz={13}
      mt={4}
      ta="right"
      data-bubble-time
      title={formatViberFullTime(timestamp)}
      // Wraps between "Edited", the date and the time in a bubble too narrow for one line
      style={{ lineHeight: "18px", color: VIBER_META_COLOR }}
    >
      {edited && <span data-edited>Edited </span>}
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

/** A system message, notice or date: a small grey pill in the middle of the chat. */
function CenterPill({
  copyLink,
  html,
  reactions,
}: {
  copyLink: React.ReactNode;
  html: string;
  reactions?: Reaction[];
}) {
  return (
    <Box ta="center" py={10} px={16} style={{ fontFamily: VIBER_FONT }}>
      <Box
        pos="relative"
        display="inline-block"
        px={14}
        py={5}
        maw="80%"
        data-center-pill
        style={{ borderRadius: 999, background: "light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.08))" }}
      >
        <Text
          size="xs"
          fw={500}
          style={{ color: VIBER_META_COLOR }}
          dangerouslySetInnerHTML={{ __html: html }}
        />
        {copyLink}
      </Box>
      {reactions && <ReactionChips reactions={reactions} />}
    </Box>
  );
}

/**
 * A call, as Viber shows one: a grey pill in the middle with the call on the first line,
 * the time on the second, and a round phone icon at the right. The export records no
 * call details (direction, length, video), so it says only who the call was with.
 */
function CallPill({
  html,
  timestamp,
  copyLink,
  reactions,
}: {
  html: string;
  timestamp: string;
  copyLink: React.ReactNode;
  reactions?: Reaction[];
}) {
  return (
    <Box ta="center" py={10} px={16} style={{ fontFamily: VIBER_FONT }}>
      <Box
        pos="relative"
        display="inline-flex"
        data-center-pill
        data-viber-call
        title={formatViberFullTime(timestamp)}
        style={{
          alignItems: "center",
          gap: 16,
          maxWidth: "80%",
          padding: "10px 14px 10px 20px",
          borderRadius: 14,
          background: VIBER_CALL_PILL,
          color: "#ffffff",
          textAlign: "left",
        }}
      >
        <Box style={{ minWidth: 0 }}>
          <Text fz={16} lh="22px" c="#ffffff" dangerouslySetInnerHTML={{ __html: html }} />
          <Text fz={13} lh="18px" c="#ffffff" data-call-time>
            <DateTimeText text={formatViberDateTime(timestamp)} />
          </Text>
        </Box>
        <Box
          aria-hidden
          style={{
            width: 34,
            height: 34,
            flexShrink: 0,
            borderRadius: "50%",
            background: VIBER_CALL_ICON,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <IconPhone size={18} color="#ffffff" />
        </Box>
        {copyLink}
      </Box>
      {reactions && <ReactionChips reactions={reactions} />}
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
    return <CenterPill html={highlighted} copyLink={copyLink("end")} reactions={message.reactions} />;
  }
  if (message.type === "call") {
    return (
      <CallPill
        html={highlighted}
        timestamp={message.timestamp}
        reactions={message.reactions}
        copyLink={copyLink("end")}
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
    <BubbleTime timestamp={message.timestamp} edited={message.edited} reply={!!message.quote} />
  );

  let content: React.ReactNode;
  if (message.type === "media" && message.mediaUrl) {
    content = (
      <Box pos="relative" maw="100%" data-viber-media>
        {message.forwarded && <ForwardedNote />}
        {quote && <Box maw={400}>{quote}</Box>}
        <MediaMessage
          mediaId={message.mediaUrl}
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
        style={{
          maxWidth: "100%",
          width: "fit-content",
          minWidth: 0,
          position: "relative",
          color: isOwner ? look.ownText : look.otherText,
          borderRadius: look.bubbleRadius,
          border: isOwner ? "1px solid transparent" : "1px solid light-dark(#ebeaeb, #34343a)",
          ...(isHighlighted
            ? { outline: `2px solid ${look.accent}`, outlineOffset: "2px" }
            : {}),
        }}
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
