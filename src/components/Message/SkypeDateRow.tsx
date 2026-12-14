import { Box, Divider, Text } from "@mantine/core";
import { SKYPE_CONTENT_INSET, SKYPE_FONT, SKYPE_META_COLOR, formatSkypeDay } from "../../look/skype";

/**
 * The date between days, like Skype's: a thin line across the conversation with the day
 * in the middle. `timestamp` is that day's first message; `label` is used without one.
 */
export function SkypeDateRow({ label, timestamp }: { label: string; timestamp?: string }) {
  const day = (timestamp && formatSkypeDay(timestamp)) || label;
  return (
    <Box pt={16} pb={6} pl={SKYPE_CONTENT_INSET} pr={16} data-date-row style={{ fontFamily: SKYPE_FONT }}>
      <Divider
        color="light-dark(#dddddf, #3a3a3a)"
        labelPosition="center"
        label={
          <Text fz={12} px={8} style={{ color: SKYPE_META_COLOR }}>
            {day}
          </Text>
        }
      />
    </Box>
  );
}
