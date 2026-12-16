import { Avatar, Menu, UnstyledButton } from "@mantine/core";
import { IconPhoto, IconTrash } from "@tabler/icons-react";
import { avatarColor, initials } from "../../look/avatar";
import { MAX_AVATAR_BYTES, useAvatarStore, useAvatarUrl } from "../../look/avatarStore";

interface ContactAvatarProps {
  /** Where the picture is stored: a person's or a chat's avatar key (see look/avatarKeys). */
  id: string;
  name: string | null | undefined;
  size: number;
  /** Clicking opens a menu to choose or remove the picture. */
  editable?: boolean;
}

/**
 * A person's round picture, as Skype and Viber show them: the picture the user chose for
 * them, or their initials on a colour of their own. Exports carry no profile pictures, so with
 * `editable` the avatar is a button that lets the user pick one (kept in this browser, or
 * by the server library when there is one).
 */
export function ContactAvatar({ id, name, size, editable = false }: ContactAvatarProps) {
  const url = useAvatarUrl(id);
  const unsaved = useAvatarStore((state) => state.unsaved[id] === true);
  const label = name ?? undefined;

  const avatar = (
    <Avatar
      src={url}
      size={size}
      radius="xl"
      color="white"
      alt={label}
      data-contact-avatar
      data-avatar-key={id}
      data-has-picture={url ? true : undefined}
      data-picture-unsaved={unsaved || undefined}
      styles={{
        root: { background: url ? undefined : avatarColor(id), flexShrink: 0 },
        placeholder: { fontSize: Math.round(size * 0.38), fontWeight: 600 },
      }}
    >
      {initials(name)}
    </Avatar>
  );

  if (!editable) return avatar;

  const choose = async () => {
    const file = await pickImage();
    if (!file) return;
    const result = await useAvatarStore.getState().setPicture(id, file);
    if (result === "invalid") {
      window.alert(
        `Choose an image file of ${Math.round(MAX_AVATAR_BYTES / (1024 * 1024))} MB or less.`,
      );
    } else if (result === "session-only") {
      window.alert(
        // Wherever pictures are kept: this browser, or the server library
        "The picture couldn't be saved, so it is shown only until this page closes.",
      );
    }
  };
  const remove = async () => {
    if (!(await useAvatarStore.getState().removePicture(id))) {
      window.alert(
        "The picture couldn't be deleted, so it is still kept. Try again.",
      );
    }
  };

  return (
    <Menu position="bottom-start" withinPortal shadow="md">
      <Menu.Target>
        <UnstyledButton
          aria-label={label ? `Picture of ${label}` : "Picture"}
          title={url ? undefined : "Choose a picture"}
          style={{ borderRadius: "50%", flexShrink: 0, lineHeight: 0 }}
        >
          {avatar}
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        {unsaved && <Menu.Label>Not saved: shown until this page closes</Menu.Label>}
        <Menu.Item
          leftSection={<IconPhoto size={14} />}
          onClick={() => void choose()}
        >
          {url ? "Change picture…" : "Choose picture…"}
        </Menu.Item>
        {url && (
          <Menu.Item
            color="red"
            leftSection={<IconTrash size={14} />}
            onClick={() => void remove()}
          >
            Remove picture
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * Asks for an image file. The input is made only for this, never added to the page, so
 * the page's only file input stays the export upload.
 */
function pickImage(): Promise<File | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.addEventListener("change", () => resolve(input.files?.[0]), { once: true });
    input.addEventListener("cancel", () => resolve(undefined), { once: true });
    input.click();
  });
}
