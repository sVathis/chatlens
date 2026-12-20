import { ActionIcon, Loader, Menu } from "@mantine/core";
import {
  IconArrowsExchange,
  IconCheck,
  IconDownload,
  IconInfoCircle,
  IconPhoneCall,
  IconPhoto,
  IconSearch,
  IconVideo,
} from "@tabler/icons-react";
import { useState, type ReactNode } from "react";
import {
  VIBER_HEADER_ICON,
  VIBER_HEADER_ICON_SIZE,
  VIBER_HEADER_ICON_STROKE,
  VIBER_HEADER_INFO,
} from "../../look/viber";

interface ViberHeaderActionsProps {
  swapped: boolean;
  roleSwapLabel: string;
  onRoleSwap: () => void;
  onMediaGallery?: () => void;
  onSearchToggle?: () => void;
  isSearchOpen: boolean;
  onLoadAll?: () => void;
  isLoadingAll: boolean;
}

const icon = { size: VIBER_HEADER_ICON_SIZE, stroke: VIBER_HEADER_ICON_STROKE };

/**
 * Viber's "add participant": a person with the plus at the top left. Tabler's has the
 * plus at the bottom right, so this one is drawn here, in Tabler's grid and line style.
 */
function IconViberAddParticipant() {
  return (
    <svg
      width={icon.size}
      height={icon.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={icon.stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M5 4v5" />
      <path d="M2.5 6.5h5" />
      <path d="M11 8.5a3.5 3.5 0 1 0 7 0a3.5 3.5 0 0 0 -7 0" />
      <path d="M8.5 20.5v-1.5a4.5 4.5 0 0 1 4.5 -4.5h3a4.5 4.5 0 0 1 4.5 4.5v1.5z" />
    </svg>
  );
}

/**
 * One of Viber's buttons that an archive has no use for. It is there for the header to
 * look like Viber's and does nothing: no handler, out of the tab order, and it says so.
 */
function Dummy({ name, children }: { name: string; children: ReactNode }) {
  const label = `${name}: not available in ChatLens`;
  return (
    <button
      type="button"
      className="viber-header-button viber-header-dummy"
      aria-disabled="true"
      aria-label={label}
      title={label}
      tabIndex={-1}
      data-viber-header-icon={name}
    >
      {children}
    </button>
  );
}

/**
 * The icons at the right of Viber's chat header, in Viber's order: search, add
 * participant, voice call, video call and chat info. Search is ChatLens' search; the
 * (i) holds ChatLens' other header functions in a menu; the three between are dummies.
 */
export function ViberHeaderActions({
  swapped,
  roleSwapLabel,
  onRoleSwap,
  onMediaGallery,
  onSearchToggle,
  isSearchOpen,
  onLoadAll,
  isLoadingAll,
}: ViberHeaderActionsProps) {
  // Only a click, tap or key takes the focus into the menu: one opened by the mouse passing
  // over it would take it from wherever it was, such as the search being typed in
  const [trapFocus, setTrapFocus] = useState(false);
  return (
    <div className="viber-header-actions" data-viber-header-actions style={{ color: VIBER_HEADER_ICON }}>
      {onSearchToggle && (
        <ActionIcon
          className="viber-header-button"
          variant="subtle"
          color="gray"
          size={38}
          aria-label="Search messages"
          title="Search messages"
          aria-pressed={isSearchOpen}
          onClick={onSearchToggle}
          data-viber-header-icon="Search"
          // Open: Viber's purple, the way the default header fills its button
          style={{ color: isSearchOpen ? VIBER_HEADER_INFO : "inherit" }}
        >
          <IconSearch {...icon} />
        </ActionIcon>
      )}
      <Dummy name="Add participant">
        <IconViberAddParticipant />
      </Dummy>
      <Dummy name="Voice call">
        <IconPhoneCall {...icon} />
      </Dummy>
      <Dummy name="Video call">
        <IconVideo {...icon} />
      </Dummy>
      {/* Opens under the mouse as asked, and by click, tap, Enter or Space where there
          is no mouse; a short delay lets the pointer cross from the icon to the menu */}
      <Menu
        trigger="click-hover"
        position="bottom-end"
        closeDelay={200}
        withArrow={false}
        trapFocus={trapFocus}
        onClose={() => setTrapFocus(false)}
      >
        <Menu.Target>
          <ActionIcon
            className="viber-header-button"
            variant="subtle"
            color="gray"
            size={38}
            aria-label="Chat info"
            onClick={() => setTrapFocus(true)}
            data-viber-header-icon="Chat info"
            style={{ color: VIBER_HEADER_INFO }}
          >
            <IconInfoCircle {...icon} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown data-viber-header-menu>
          {onMediaGallery && (
            <Menu.Item leftSection={<IconPhoto size={18} />} onClick={onMediaGallery}>
              Media gallery
            </Menu.Item>
          )}
          {onLoadAll && (
            <Menu.Item
              leftSection={isLoadingAll ? <Loader size={18} /> : <IconDownload size={18} />}
              onClick={onLoadAll}
              disabled={isLoadingAll}
              aria-busy={isLoadingAll || undefined}
            >
              Load all messages
            </Menu.Item>
          )}
          {/* Its words say which way it is, as the default header's button does; the
              tick is for the eye */}
          <Menu.Item
            data-checked={swapped || undefined}
            leftSection={<IconArrowsExchange size={18} />}
            rightSection={swapped ? <IconCheck size={16} /> : undefined}
            onClick={onRoleSwap}
          >
            {roleSwapLabel}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </div>
  );
}
