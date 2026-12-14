import { ActionIcon, Menu, useMantineColorScheme, useComputedColorScheme } from "@mantine/core";
import { IconCheck, IconDeviceDesktop, IconMoon, IconSun } from "@tabler/icons-react";

const CHOICES = [
	{ value: "auto", label: "Match browser", icon: IconDeviceDesktop },
	{ value: "light", label: "Light", icon: IconSun },
	{ value: "dark", label: "Dark", icon: IconMoon },
] as const;

/**
 * Chooses between the light and the dark look. The page follows the browser's (or the
 * system's) setting until the user picks one here, and "Match browser" goes back to
 * that. Mantine keeps the choice in this browser, so it is still set on the next visit.
 * The button shows what is on screen now: a sun in the light look, a moon in the dark.
 */
export function ColorSchemeToggle() {
	const { colorScheme, setColorScheme } = useMantineColorScheme();
	const shown = useComputedColorScheme();
	const ShownIcon = shown === "dark" ? IconMoon : IconSun;

	return (
		<Menu position="bottom-end" withinPortal shadow="md">
			<Menu.Target>
				<ActionIcon
					variant="subtle"
					size="lg"
					aria-label="Color scheme"
					data-color-scheme-choice={colorScheme}
				>
					<ShownIcon size={20} />
				</ActionIcon>
			</Menu.Target>
			<Menu.Dropdown>
				<Menu.Label>Appearance</Menu.Label>
				{CHOICES.map(({ value, label, icon: Icon }) => (
					<Menu.Item
						key={value}
						// Mantine sets the item's role itself, so the choice in force is marked this way
						aria-current={colorScheme === value ? "true" : undefined}
						leftSection={<Icon size={16} />}
						rightSection={colorScheme === value ? <IconCheck size={14} /> : null}
						onClick={() => setColorScheme(value)}
					>
						{label}
					</Menu.Item>
				))}
			</Menu.Dropdown>
		</Menu>
	);
}
