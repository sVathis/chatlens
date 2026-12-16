import { Alert, Button, Center, Code, Stack, Text } from "@mantine/core";
import { IconAlertCircle, IconExternalLink, IconLink } from "@tabler/icons-react";
import { useCallback, useEffect } from "react";
import { FileUpload } from "../Upload/FileUpload";
import { useMessageStore, useExportData } from "../../store/messageStore";
import { useLibraryBusy, useLibraryStore } from "../../store/libraryStore";
import { ArchiveSwitchNotice, LibraryNotice } from "./LibraryStart";
import type { ChatExport } from "../../model/chat";
import { MessageView } from "../Message/MessageView";
import { useDeepLinkNavigation } from "../../hooks/useDeepLinkNavigation";
import { ExportApprovalDialog, ExportCopyNotice } from "./ExportTransfer";

export function MainContent() {
	const { setExportData } = useMessageStore();
	const exportData = useExportData();
	const requestedDeepLink = useMessageStore((state) => state.requestedDeepLink);
	const navigationError = useMessageStore((state) => state.navigationError);
	const setNavigationError = useMessageStore((state) => state.setNavigationError);
	const unloadExport = useMessageStore((state) => state.unloadExport);
	const { forwardedTarget, exportCopy, approvalRequest } = useDeepLinkNavigation();
	const libraryBusy = useLibraryBusy();
	const archiveId = useMessageStore((state) => state.archiveId);
	const archiveRevision = useMessageStore((state) => state.archiveRevision);

	// After the URL's link has been applied (above), so the library opens the archive it
	// points into. Does nothing without a server.
	useEffect(() => {
		void useLibraryStore.getState().start();
	}, []);

	const handleFileProcessed = useCallback((data: ChatExport) => {
		setExportData(data);
	}, [setExportData]);

	const errorAlert = navigationError && (
		<Alert
			icon={<IconAlertCircle size={16} />}
			title="Could not open link"
			color="red"
			variant="light"
			radius={0}
			withCloseButton
			onClose={() => setNavigationError(null)}
			style={{ flexShrink: 0 }}
		>
			<Stack gap="xs" align="flex-start">
				<Text size="sm">{navigationError.message}</Text>
				{/* The link may come from a different export: load that one and the link completes */}
				{exportData && requestedDeepLink && navigationError.kind !== "invalid-link" && (
					<Button size="xs" variant="light" color="red" onClick={unloadExport}>
						Load another export
					</Button>
				)}
			</Stack>
		</Alert>
	);

	if (!exportData) {
		const notice = exportCopy ? (
			<ExportCopyNotice state={exportCopy} />
		) : forwardedTarget ? (
			<Alert icon={<IconExternalLink size={16} />} color="teal" title="Opened in your other ChatLens tab">
				<Text size="sm">
					Another ChatLens tab already has this export loaded and is now showing the linked message. Switch to that tab, or load the export below to view it here.
				</Text>
			</Alert>
		) : requestedDeepLink ? (
			<Alert icon={<IconLink size={16} />} color="blue" title="Load the export to open this link">
				<Stack gap={4}>
					<Text size="sm">
						This link points to {requestedDeepLink.messageId ? "a message in " : ""}conversation <Code>{requestedDeepLink.conversationId}</Code>. Load the Skype export that contains it and ChatLens will jump straight there. Nothing is kept between visits, so the export has to be loaded in each new tab.
					</Text>
				</Stack>
			</Alert>
		) : null;

		return (
			libraryBusy ? (
				<Center h="100%">
					<LibraryNotice />
				</Center>
			) : (
			<Center h="100%" style={{ overflow: "auto" }}>
				<Stack gap="md" py="md">
					{errorAlert}
					<FileUpload
						onFileProcessed={handleFileProcessed}
						notice={
							<>
								<LibraryNotice />
								{notice}
							</>
						}
					/>
				</Stack>
			</Center>
			)
		);
	}

	return (
		<Stack h="100%" gap={0} style={{ overflow: "auto" }}>
			{errorAlert}
			<ArchiveSwitchNotice />
			{/* A new view for each archive, and for each reading of one: nothing about a
			    conversation (what was processed, a search, the gallery) carries over to the same
			    conversation in another archive, or as an import has since changed it */}
			<MessageView key={`${archiveId}:${archiveRevision}`} />
			<ExportApprovalDialog request={approvalRequest} />
		</Stack>
	);
}
