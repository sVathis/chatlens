import { Paper, Group, Text, ActionIcon, Tooltip } from "@mantine/core";
import { IconArrowsExchange, IconPhoto, IconSearch, IconDownload } from "@tabler/icons-react";
import { useMemo } from "react";
import { useLook } from "../../look";
import { VIBER_FONT, VIBER_META_COLOR } from "../../look/viber";
import { ContactAvatar } from "./ContactAvatar";
import { ViberHeaderActions } from "./ViberHeaderActions";

interface MessageHeaderProps {
  title: string;
  /** Under the title in the Viber look, such as the other person's phone number. */
  subtitle?: string;
  /** Whose picture the Viber look shows beside the title (and lets the user choose). */
  avatarId?: string;
  swapped: boolean;
  onRoleSwap: () => void;
  onMediaGallery?: () => void;
  hasMedia?: boolean;
  onSearchToggle?: () => void;
  isSearchOpen?: boolean;
  onLoadAll?: () => void;
  hasMoreMessages?: boolean;
  isLoadingAll?: boolean;
}

export function MessageHeader({
  title,
  subtitle,
  avatarId,
  swapped,
  onRoleSwap,
  onMediaGallery,
  hasMedia = false,
  onSearchToggle,
  isSearchOpen = false,
  onLoadAll,
  hasMoreMessages = false,
  isLoadingAll = false,
}: MessageHeaderProps) {
  const roleSwapTooltip = useMemo(
    () =>
      swapped
        ? "Switch back to your perspective"
        : "View from other person's perspective",
    [swapped],
  );

  const look = useLook();
  // Viber's header: white, with the person's picture, name and number
  const viber = look.id === "viber";
  // The exporter titles a direct chat "Name (+number)"; the number goes on its own line
  const name =
    viber && subtitle && title.endsWith(` (${subtitle})`)
      ? title.slice(0, -(subtitle.length + 3))
      : title;

  return (
    <Paper
      px="lg"
      py={viber ? 14 : "md"}
      withBorder
      data-message-header
      className={viber ? "viber-header" : undefined}
      style={{
        flexShrink: 0,
        ...(viber ? { fontFamily: VIBER_FONT, borderColor: "light-dark(#e4e9f2, #2e2e34)" } : {}),
      }}
      bg={
        viber
          ? "light-dark(#ffffff, #1f1f23)"
          : "light-dark(var(--mantine-color-gray-0), var(--mantine-color-dark-7))"
      }
    >
      <Group justify="space-between" align="center" wrap="nowrap">
        {viber ? (
          <Group gap={20} wrap="nowrap" className="viber-header-person" style={{ minWidth: 0 }}>
            {avatarId && <ContactAvatar id={avatarId} name={name} size={52} editable />}
            <div style={{ minWidth: 0 }}>
              <Text fz={21} lh="28px" lineClamp={1} title={name} data-header-title>
                {name}
              </Text>
              {subtitle && (
                <Text fz={16} lh="22px" lineClamp={1} data-header-subtitle style={{ color: VIBER_META_COLOR }}>
                  {subtitle}
                </Text>
              )}
            </div>
          </Group>
        ) : (
          <Text size="lg" fw={600}>
            {title}
          </Text>
        )}
        {viber ? (
          // Viber's five icons; what the buttons below do is under its (i)
          <ViberHeaderActions
            swapped={swapped}
            roleSwapLabel={roleSwapTooltip}
            onRoleSwap={onRoleSwap}
            onMediaGallery={hasMedia ? onMediaGallery : undefined}
            onSearchToggle={onSearchToggle}
            isSearchOpen={isSearchOpen}
            onLoadAll={hasMoreMessages ? onLoadAll : undefined}
            isLoadingAll={isLoadingAll}
          />
        ) : (
          <Group gap="xs">
            {hasMedia && onMediaGallery && (
              <Tooltip label="Media gallery" position="bottom">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  onClick={onMediaGallery}
                  size="lg"
                >
                  <IconPhoto size={20} />
                </ActionIcon>
              </Tooltip>
            )}
            {hasMoreMessages && onLoadAll && (
              <Tooltip label="Load all messages" position="bottom">
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  onClick={onLoadAll}
                  size="lg"
                  aria-label="Load all messages"
                  loading={isLoadingAll}
                  disabled={isLoadingAll}
                >
                  <IconDownload size={20} />
                </ActionIcon>
              </Tooltip>
            )}
            {onSearchToggle && (
              <Tooltip label="Search messages" position="bottom">
                <ActionIcon
                  aria-label="Search messages"
                  variant={isSearchOpen ? "filled" : "subtle"}
                  color={isSearchOpen ? "blue" : "gray"}
                  onClick={onSearchToggle}
                  size="lg"
                >
                  <IconSearch size={20} />
                </ActionIcon>
              </Tooltip>
            )}
            <Tooltip label={roleSwapTooltip} position="bottom">
              <ActionIcon
                aria-label={roleSwapTooltip}
                variant={swapped ? "filled" : "subtle"}
                color={swapped ? "blue" : "gray"}
                onClick={onRoleSwap}
                size="lg"
              >
                <IconArrowsExchange size={20} />
              </ActionIcon>
            </Tooltip>
          </Group>
        )}
      </Group>
    </Paper>
  );
}

