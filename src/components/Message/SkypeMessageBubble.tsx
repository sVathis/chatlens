import { Box, Paper, Stack, Text } from "@mantine/core";
import { IconMoodSmile } from "@tabler/icons-react";
import { skypeLook as look } from "../../look";
import { MESSAGE_TEXT_STYLE } from "../../constants/messageBubble";
import { highlightSearchMatch } from "../../utils/messageSearch";
import { AttachmentContent } from "./AttachmentContent";
import { CopyMessageLinkButton } from "./CopyMessageLinkButton";
import { MediaMessage } from "./MediaMessage";
import { DefaultMessageBubble, type MessageBubbleProps } from "./MessageBubble";
import { ContactLine, DateTimeText, ForwardedNote, LinkCard, LocationLine } from "./MessageParts";
import { SkypeQuote } from "./SkypeQuote";
import { ReactionChips } from "./ReactionChips";
import { ContactAvatar } from "./ContactAvatar";
import { usePersonAvatarKey } from "../../look/avatarKeys";
import {
  SKYPE_AVATAR_GAP as AVATAR_GAP,
  SKYPE_AVATAR_SIZE as AVATAR_SIZE,
  SKYPE_FONT,
  SKYPE_META_COLOR as META_COLOR,
  formatSkypeDateTime,
  formatSkypeFullTime,
} from "../../look/skype";

/** "Name, 24 May 2023, 12:48 PM" above other people's messages; the date and time above the owner's. */
function MetaLine({
  name,
  timestamp,
  edited,
  isOwner,
}: {
  name?: string | null;
  timestamp: string;
  edited?: boolean;
  isOwner: boolean;
}) {
  const time = formatSkypeDateTime(timestamp);
  return (
    <Text
      fz={12}
      lh="16px"
      mb={6}
      ta={isOwner ? "right" : "left"}
      data-skype-meta
      title={formatSkypeFullTime(timestamp)}
      // Wraps on a narrow pane, instead of running out of it
      style={{ color: META_COLOR, maxWidth: "100%", overflowWrap: "anywhere" }}
    >
      {name && `${name}, `}
      <DateTimeText text={time} />
      {edited && <span data-edited>{" · Edited"}</span>}
    </Text>
  );
}

/**
 * A message the way Skype for desktop shows it: the sender's picture, name and time
 * above the first of a run of messages, flat rounded bubbles (grey for others, light
 * cyan for the owner on the right) and the reaction smiley beside others' messages.
 * Calls, system messages and notices keep the default look, with their date and time
 * under them.
 */
export function SkypeMessageBubble(props: MessageBubbleProps) {
  const {
    message,
    showSender,
    isRoleSwapped = false,
    userDisplayName = "You",
    searchQuery = "",
    isHighlighted = false,
    onCopyLink,
  } = props;

  const avatarKey = usePersonAvatarKey(message.from);

  if (message.type === "system" || message.type === "call" || message.type === "notice") {
    return (
      <Box style={{ fontFamily: SKYPE_FONT }}>
        <DefaultMessageBubble
          {...props}
          eventTime={{
            text: formatSkypeDateTime(message.timestamp),
            full: formatSkypeFullTime(message.timestamp),
          }}
        />
      </Box>
    );
  }

  const isOwner = message.isOwner;
  const name = isRoleSwapped && !isOwner ? userDisplayName : message.displayName;
  const highlighted = searchQuery
    ? highlightSearchMatch(message.content, searchQuery)
    : message.content;
  const textColor = isOwner ? look.ownText : look.otherText;
  const copyLink = onCopyLink ? (
    <CopyMessageLinkButton messageId={message.id} onCopy={onCopyLink} placement="inline" />
  ) : null;
  // Shown once per run of messages, in the header; a later message that was edited
  // says so beside its bubble
  const editedAside = message.edited && !showSender;
  const fullTime = formatSkypeFullTime(message.timestamp);

  const textStyle = { ...MESSAGE_TEXT_STYLE, fontSize: 15, lineHeight: "23px", wordSpacing: "normal" };
  const caption = message.caption ? (
    <Text
      mt={4}
      c={textColor}
      style={textStyle}
      dangerouslySetInnerHTML={{ __html: message.caption }}
    />
  ) : null;

  let bubble: React.ReactNode;
  if (message.type === "media" && message.mediaUrl) {
    bubble = (
      <Box pos="relative" maw="100%" data-skype-media>
        {message.forwarded && <ForwardedNote />}
        {message.quote && (
          // A photo or file sent as a reply: what it replies to, in a bubble of its own
          <Paper
            px={13}
            py={10}
            mb={4}
            data-skype-bubble
            bg={isOwner ? look.ownBubble : look.otherBubble}
            style={{ width: "fit-content", maxWidth: "100%", color: textColor, borderRadius: look.bubbleRadius }}
          >
            <SkypeQuote
              quote={message.quote}
              searchQuery={searchQuery}
              standalone
            />
          </Paper>
        )}
        <MediaMessage mediaId={message.mediaUrl} messageId={message.id} isOwner={isOwner} />
        {caption}
      </Box>
    );
  } else {
    const text = (
      <Text
        c={textColor}
        style={textStyle}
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
    bubble = (
      <Paper
        px={13}
        py={10}
        data-skype-bubble
        bg={isOwner ? look.ownBubble : look.otherBubble}
        style={{
          position: "relative",
          minWidth: 0,
          maxWidth: "100%",
          width: "fit-content",
          color: textColor,
          borderRadius: look.bubbleRadius,
          ...(isHighlighted ? { outline: `2px solid ${look.accent}`, outlineOffset: "2px" } : {}),
        }}
      >
        {message.forwarded && <ForwardedNote />}
        {message.quote && (
          <SkypeQuote
            quote={message.quote}
            searchQuery={searchQuery}
          />
        )}
        {body}
        {message.link && <LinkCard link={message.link} />}
        {message.location && <LocationLine location={message.location} />}
        {message.contactCard && <ContactLine card={message.contactCard} />}
        {caption}
      </Paper>
    );
  }

  const aside = (
    <>
      {!isOwner && (
        <IconMoodSmile
          size={18}
          stroke={1.4}
          aria-hidden
          data-skype-smiley
          style={{ color: META_COLOR, flexShrink: 0, marginTop: 4 }}
        />
      )}
      {editedAside && (
        <Text fz={11} data-edited style={{ color: META_COLOR, flexShrink: 0, marginTop: 4 }}>
          Edited
        </Text>
      )}
      {!showSender && (
        // Later messages of a run have no header, so their date and time are beside them:
        // always shown, so that a screenshot of any message says when it was sent
        <Text
          component="time"
          dateTime={message.timestamp}
          fz={11}
          data-skype-time
          title={fullTime}
          style={{ color: META_COLOR, marginTop: 4 }}
        >
          <DateTimeText text={formatSkypeDateTime(message.timestamp)} />
        </Text>
      )}
    </>
  );

  const bubbleRow = (
    <Box className="skype-bubble-row" style={{ flexDirection: isOwner ? "row-reverse" : "row" }}>
      {/* The full date and time of every message, on hover */}
      <Box style={{ minWidth: 0, flex: "0 1 auto" }} title={fullTime} data-skype-full-time>
        {bubble}
      </Box>
      {/* Kept together, so that on a narrow pane they go under the bubble as one line */}
      <Box className="skype-bubble-aside" style={{ flexDirection: isOwner ? "row-reverse" : "row" }}>
        {aside}
        {/* Its own place after the smiley and the time, so they never overlap */}
        {copyLink}
      </Box>
    </Box>
  );

  return (
    <Box
      w="100%"
      pt={showSender ? 14 : 2}
      pb={2}
      pl={16}
      pr={16}
      data-skype-row
      className="skype-row"
      style={{ fontFamily: SKYPE_FONT }}
    >
      <Box
        style={{
          display: "flex",
          gap: AVATAR_GAP,
          alignItems: "flex-start",
          justifyContent: isOwner ? "flex-end" : "flex-start",
        }}
      >
        {!isOwner && (
          <Box w={AVATAR_SIZE} style={{ flexShrink: 0 }}>
            {showSender && (
              <ContactAvatar id={avatarKey} name={name} size={AVATAR_SIZE} editable />
            )}
          </Box>
        )}
        <Stack
          gap={0}
          align={isOwner ? "flex-end" : "flex-start"}
          // Its width is in messageLooks.css: a share of a wide pane, all of a narrow one
          className="skype-stack"
          data-side={isOwner ? "own" : "other"}
        >
          {showSender && (
            <MetaLine
              name={isOwner ? null : name}
              timestamp={message.timestamp}
              edited={message.edited}
              isOwner={isOwner}
            />
          )}
          {bubbleRow}
          {message.reactions && (
            <ReactionChips reactions={message.reactions} align={isOwner ? "end" : "start"} />
          )}
        </Stack>
      </Box>
    </Box>
  );
}
