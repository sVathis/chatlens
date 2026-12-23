import { Paper, Text, Loader, Center, Box } from "@mantine/core";
import { useState, useEffect, useRef, useCallback } from "react";
import { useMediaFiles } from "../../hooks/useMediaFiles";
import { useSource } from "../../hooks/useSource";
import type { MediaMetadata } from "../../types/messages";
import { MediaViewer } from "./MediaViewer";
import { useMediaNavigation } from "../../hooks/useMediaGallery";
import { useLook } from "../../look";
import { IconPlayerPlayFilled } from "@tabler/icons-react";
import { revokeObjectUrl } from "../../utils/urlManager";
import {
  MEDIA_PAPER_STYLE,
  MEDIA_IMAGE_STYLE,
  FILENAME_TEXT_STYLE,
  PLAY_BUTTON_SIZE,
  PLAY_ICON_SIZE,
} from "../../constants/media";

interface MediaMessageProps {
  /** The file in the export folder (what the source's media resolver opens). */
  mediaId: string;
  /** The message it is in: what tells two messages with the same file apart in the gallery. */
  messageId: string;
  isOwner: boolean;
  /** A sticker: shown without a bubble behind it. */
  sticker?: boolean;
  /**
   * The picture fills the top of a bubble the caller draws, edge to edge, with no frame
   * and no file name under it (Viber's photo with a caption).
   */
  flush?: boolean;
  /** Drawn over the picture, at its bottom right (the time, in Viber). */
  overlay?: React.ReactNode;
}

export function MediaMessage({
  mediaId,
  messageId,
  isOwner,
  sticker = false,
  flush = false,
  overlay,
}: MediaMessageProps) {
  const mediaFiles = useMediaFiles();
  const { media } = useSource();
  const look = useLook();
  const bubbleBg = sticker ? "transparent" : isOwner ? look.mediaOwn : look.mediaOther;
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<MediaMetadata | null>(null);
  const [mediaType, setMediaType] = useState<"image" | "video" | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewerOpened, setViewerOpened] = useState(false);
  const [currentViewId, setCurrentViewId] = useState(messageId);
  const imageLoadedRef = useRef(false);
  const thumbLoadedRef = useRef(false);
  const urlRef = useRef<string | null>(null);
  const thumbUrlRef = useRef<string | null>(null);

  const navigation = useMediaNavigation(currentViewId, viewerOpened);
  const hasNavigation = !navigation.isLoading && navigation.totalMedia > 1;

  const handleOpenViewer = useCallback(() => {
    setCurrentViewId(messageId);
    setViewerOpened(true);
  }, [messageId]);

  const handleClose = useCallback(() => {
    setViewerOpened(false);
  }, []);

  const handlePrevious = useCallback(() => {
    if (navigation.previousItem) {
      setCurrentViewId(navigation.previousItem.id);
    }
  }, [navigation.previousItem]);

  const handleNext = useCallback(() => {
    if (navigation.nextItem) {
      setCurrentViewId(navigation.nextItem.id);
    }
  }, [navigation.nextItem]);

  const handleNavigateToIndex = useCallback(
    (index: number) => {
      if (navigation.mediaItems[index]) {
        setCurrentViewId(navigation.mediaItems[index].id);
      }
    },
    [navigation.mediaItems],
  );

  useEffect(() => {
    let cancelled = false;
    imageLoadedRef.current = false;
    thumbLoadedRef.current = false;

    async function loadMedia() {
      if (!mediaFiles) {
        if (!cancelled) {
          console.error("[MediaMessage] No media files available:", {
            mediaId,
          });
          setError("No media files available");
          setIsLoading(false);
        }
        return;
      }

      try {
        const [meta, type, url] = await Promise.all([
          media.getMetadata(mediaId, mediaFiles),
          media.getType(mediaId, mediaFiles),
          media.createUrl(mediaId, mediaFiles),
        ]);

        if (cancelled) {
          if (url) revokeObjectUrl(url, false);
          return;
        }

        if (meta) setMetadata(meta);

        setMediaType(type);

        if (url) {
          urlRef.current = url;
          setMediaUrl(url);

          if (type === "video") {
            try {
              const thumb = await media.createThumbnailUrl(
                mediaId,
                mediaFiles,
              );
              if (!cancelled && thumb) {
                thumbUrlRef.current = thumb;
                setThumbnailUrl(thumb);
              }
            } catch (error) {
              console.error("[MediaMessage] Failed to load video thumbnail:", {
                error,
                mediaId,
              });
            }
          }
        } else {
          console.error("[MediaMessage] Media file not found:", {
            mediaId,
            mediaType: type,
          });
          setError("Media file not found");
        }
      } catch (error) {
        console.error("[MediaMessage] Failed to load media:", {
          error,
          mediaId,
          hasMediaFiles: !!mediaFiles,
        });
        if (!cancelled) setError("Failed to load media");
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    loadMedia();

    return () => {
      cancelled = true;
      revokeObjectUrl(urlRef.current, imageLoadedRef.current);
      revokeObjectUrl(thumbUrlRef.current, thumbLoadedRef.current);
      urlRef.current = null;
      thumbUrlRef.current = null;
    };
  }, [mediaId, mediaFiles, media]);

  const paperBaseStyle = {
    maxWidth: "400px",
    width: "auto",
  } as const;

  // Edge to edge in the caller's bubble: no padding, corners or colour of its own; the
  // picture is as wide as the bubble lets it be, and centred when it is narrower. The
  // frame is tall enough for the overlay, which a very small picture alone isn't.
  const framePadding = sticker || flush ? 0 : 4;
  const frameBg = flush ? "transparent" : bubbleBg;
  const frameStyle = flush
    ? ({
        ...MEDIA_PAPER_STYLE,
        display: "block",
        width: "100%",
        maxWidth: "100%",
        position: "relative",
        minHeight: overlay ? 60 : undefined,
      } as const)
    : MEDIA_PAPER_STYLE;
  const imageStyle = flush
    ? ({ ...MEDIA_IMAGE_STYLE, maxWidth: "100%", borderRadius: 0, margin: "0 auto" } as const)
    : MEDIA_IMAGE_STYLE;
  // A click on the overlay (Viber's "Edited" button, and the list of edits it opens, whose
  // events reach here through its portal) is its own: it doesn't open the viewer too
  const overlayBox = overlay ? (
    <Box
      pos="absolute"
      right={8}
      bottom={8}
      left={8}
      ta="right"
      style={{ pointerEvents: "none" }}
      onClick={(event) => event.stopPropagation()}
    >
      {overlay}
    </Box>
  ) : null;
  const filename =
    !flush && metadata?.filename ? (
      <Text size="xs" c="dimmed" mt={4} style={FILENAME_TEXT_STYLE}>
        {metadata.filename}
      </Text>
    ) : null;
  // With no picture to draw it on (loading, missing, not a picture), the overlay goes under
  const withOverlayBelow = (node: React.ReactNode) =>
    overlay ? (
      <>
        {node}
        <Box ta="right" px={8} pb={8}>
          {overlay}
        </Box>
      </>
    ) : (
      node
    );

  if (isLoading) {
    return withOverlayBelow(
      <Paper
        px="md"
        py="sm"
        radius="lg"
        bg={bubbleBg}
        style={paperBaseStyle}
      >
        <Center p="xl">
          <Loader size="sm" color={isOwner ? look.mediaOwnText : look.id === "default" ? "blue" : look.accent} />
        </Center>
      </Paper>
    );
  }

  if (error || !mediaUrl) {
    return withOverlayBelow(
      <Paper
        px="md"
        py="sm"
        radius="lg"
        bg={bubbleBg}
        style={paperBaseStyle}
      >
        <Text size="sm" c={isOwner ? look.mediaOwnText : look.mediaOtherText} data-media-missing>
          📎 {metadata?.filename || "Media file not available"}
        </Text>
      </Paper>
    );
  }

  const renderMediaViewer = () => (
    <MediaViewer
      opened={viewerOpened}
      onClose={handleClose}
      // The file of the item being viewed; this message's own until the gallery has loaded
      mediaId={navigation.currentItem?.mediaId ?? mediaId}
      initialMediaUrl={currentViewId === messageId ? mediaUrl : undefined}
      initialMetadata={currentViewId === messageId ? metadata : undefined}
      onPrevious={hasNavigation ? handlePrevious : undefined}
      onNext={hasNavigation ? handleNext : undefined}
      onNavigateToIndex={hasNavigation ? handleNavigateToIndex : undefined}
      hasPrevious={hasNavigation && navigation.hasPrevious}
      hasNext={hasNavigation && navigation.hasNext}
      currentIndex={navigation.currentIndex}
      totalMedia={navigation.totalMedia}
      mediaItems={hasNavigation ? navigation.mediaItems : []}
      isLoadingGallery={navigation.isLoading}
    />
  );

  const renderMediaContent = (
    src: string,
    alt: string,
    onLoad: () => void,
    onError: (e: React.SyntheticEvent<HTMLImageElement>) => void,
  ) => (
    <>
      <Box display="contents">
        <Paper
          p={framePadding}
          radius={flush ? 0 : "lg"}
          bg={frameBg}
          style={frameStyle}
          onClick={handleOpenViewer}
        >
          <img
            src={src}
            alt={alt}
            onLoad={onLoad}
            onError={onError}
            style={imageStyle}
          />
          {overlayBox}
        </Paper>
        {filename}
      </Box>
      {renderMediaViewer()}
    </>
  );

  if (mediaType === "image") {
    return renderMediaContent(
      mediaUrl,
      metadata?.filename || "Shared image",
      () => {
        imageLoadedRef.current = true;
      },
      (e) => {
        imageLoadedRef.current = true;
        console.error("[MediaMessage] Image load error:", {
          error: e,
          mediaId,
          mediaUrl,
          mediaType,
        });
      },
    );
  }

  if (mediaType === "video") {
    const playButtonStyle = {
      position: "absolute" as const,
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
      backgroundColor: "rgba(0, 0, 0, 0.6)",
      borderRadius: "50%",
      width: `${PLAY_BUTTON_SIZE}px`,
      height: `${PLAY_BUTTON_SIZE}px`,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
    };

    return (
      <>
        <Box display="contents">
          <Paper
            p={framePadding}
            radius={flush ? 0 : "lg"}
            bg={frameBg}
            style={{ ...frameStyle, position: "relative" }}
            onClick={handleOpenViewer}
          >
            <Box
              style={{
                position: "relative",
                display: flush ? "block" : "inline-block",
                ...(flush ? { width: "fit-content", maxWidth: "100%", margin: "0 auto" } : {}),
              }}
            >
              {thumbnailUrl ? (
                <img
                  src={thumbnailUrl}
                  alt={metadata?.filename || "Shared video"}
                  onLoad={() => {
                    thumbLoadedRef.current = true;
                  }}
                  onError={(e) => {
                    thumbLoadedRef.current = true;
                    console.error("[MediaMessage] Thumbnail load error:", {
                      error: e,
                      mediaId,
                      thumbnailUrl,
                      mediaType,
                    });
                  }}
                  style={imageStyle}
                />
              ) : (
                // No still image in the export (Viber's): the first frame of the video itself
                <video
                  src={mediaUrl}
                  preload="metadata"
                  muted
                  aria-label={metadata?.filename || "Shared video"}
                  style={imageStyle}
                />
              )}
              <Box style={playButtonStyle}>
                <IconPlayerPlayFilled size={PLAY_ICON_SIZE} color="white" />
              </Box>
            </Box>
            {overlayBox}
          </Paper>
          {filename}
        </Box>
        {renderMediaViewer()}
      </>
    );
  }

  return withOverlayBelow(
    <Paper
      px="md"
      py="sm"
      radius="lg"
      bg={bubbleBg}
      style={paperBaseStyle}
    >
      <a
        href={mediaUrl}
        download={metadata?.filename}
        style={{
          color: isOwner ? look.mediaOwnText : look.mediaOtherLink,
          textDecoration: "none",
        }}
      >
        <Text size="sm">📎 {metadata?.filename || "Download file"}</Text>
      </a>
    </Paper>
  );
}
