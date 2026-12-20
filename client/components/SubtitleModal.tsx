import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react';
import { useQueue } from '../context/QueueContext';
import { copyTextToClipboard } from '../utils/clipboard';
import { ResolutionBadgePill } from './PosterCard';
import {
  AudioTrack,
  RESOLUTION_PRESETS,
  ResolutionPresetId,
  StreamFormat,
  SubtitleTrack,
  computeBitrateSliderConfig,
  computeResolutionPresetsConfig,
  formatAudioLabel,
  formatMbps,
  formatRequestOptions,
  formatSubtitleLabel,
  pickPreferredAudioTrack,
  pickStreamPath,
  streamFormatLabel,
} from '../utils/tracks';

export type { AudioTrack, SubtitleTrack };

interface SubtitleModalProps {
  isOpen: boolean;
  onClose: () => void;
  itemId: string;
  itemName: string;
  contextLabel?: string;
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
  subtitles?: SubtitleTrack[];
  audioTracks?: AudioTrack[];
}

function SubtitleModal({
  isOpen,
  onClose,
  itemId,
  itemName,
  contextLabel,
  videoBitrate,
  videoWidth,
  videoHeight,
  subtitles = [],
  audioTracks = [],
}: SubtitleModalProps) {
  const { addItem, preferredAudioLang } = useQueue();
  const bitrateConfig = useMemo(() => computeBitrateSliderConfig([videoBitrate]), [videoBitrate]);
  const resolutionConfig = useMemo(
    () => computeResolutionPresetsConfig([{ width: videoWidth, height: videoHeight }]),
    [videoWidth, videoHeight],
  );
  const [selectedAudio, setSelectedAudio] = useState<string>('');
  const [selectedSubtitle, setSelectedSubtitle] = useState<string>('');
  const [bakeSubtitles, setBakeSubtitles] = useState<boolean>(true);
  const [streamFormat, setStreamFormat] = useState<StreamFormat>('hls-mp4');
  const [selectedResolution, setSelectedResolution] = useState<ResolutionPresetId | null>(
    resolutionConfig.defaultPreset,
  );
  const [maxBitrateMbps, setMaxBitrateMbps] = useState<number>(bitrateConfig.defaultMbps);
  const [generatedUrl, setGeneratedUrl] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setTemporaryCopyStatus = (status: 'copied' | 'failed') => {
    setCopyStatus(status);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopyStatus('idle'), 3000);
  };

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      const initialAudio = pickPreferredAudioTrack(audioTracks, preferredAudioLang);
      setSelectedAudio(initialAudio ? String(initialAudio.index) : '');
      setSelectedSubtitle('');
      setBakeSubtitles(true);
      setStreamFormat('hls-mp4');
      setSelectedResolution(resolutionConfig.defaultPreset);
      setMaxBitrateMbps(bitrateConfig.defaultMbps);
      setGeneratedUrl('');
      setIsSubmitting(false);
      setError(null);
      setCopyStatus('idle');
    }
  }, [
    isOpen,
    itemId,
    audioTracks,
    preferredAudioLang,
    bitrateConfig.defaultMbps,
    resolutionConfig.defaultPreset,
  ]);

  const handleSubtitleChange = (value: string) => {
    setSelectedSubtitle(value);
    // Baking subtitles requires transcoding; switch off Direct Play automatically
    if (value !== '' && bakeSubtitles && streamFormat === 'direct') {
      setStreamFormat('hls-mp4');
    }
  };

  const handleBakeToggle = (checked: boolean) => {
    setBakeSubtitles(checked);
    if (checked && selectedSubtitle !== '' && streamFormat === 'direct') {
      setStreamFormat('hls-mp4');
    }
  };

  const handleConfirm = async () => {
    setIsSubmitting(true);
    setError(null);

    const audioStreamIndex = selectedAudio === '' ? null : Number(selectedAudio);
    const subtitleStreamIndex = selectedSubtitle === '' ? null : Number(selectedSubtitle);
    const effectiveFormat: StreamFormat =
      subtitleStreamIndex !== null && bakeSubtitles && streamFormat === 'direct'
        ? 'hls-mp4'
        : streamFormat;
    const formatOpts = formatRequestOptions(effectiveFormat);
    const activeResolutionPreset =
      effectiveFormat !== 'direct' && resolutionConfig.presets.length > 0 && selectedResolution
        ? RESOLUTION_PRESETS[selectedResolution]
        : null;

    try {
      const mintTitle =
        contextLabel && (contextLabel.includes(' · ') || /^E\d+/i.test(itemName))
          ? `${contextLabel} - ${itemName}`
          : itemName;
      const response = await fetch(`/i/${itemId}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: mintTitle,
          audioStreamIndex,
          subtitleStreamIndex,
          bakeSubtitles: subtitleStreamIndex !== null ? bakeSubtitles : undefined,
          subtitleMethod:
            subtitleStreamIndex !== null
              ? bakeSubtitles
                ? 'Encode'
                : effectiveFormat.startsWith('hls')
                  ? 'Drop'
                  : 'Embed'
              : undefined,
          videoBitrate: effectiveFormat === 'direct' ? undefined : Math.round(maxBitrateMbps * 1_000_000),
          maxWidth: activeResolutionPreset?.maxWidth,
          maxHeight: activeResolutionPreset?.maxHeight,
          ...formatOpts,
        }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || `Failed to create proxy: ${response.status}`);
      }

      const data = await response.json();
      const path = pickStreamPath(effectiveFormat, data);
      const url = `${window.location.origin}${path}`;

      setGeneratedUrl(url);

      const ok = await copyTextToClipboard(url, modalBodyRef.current);
      if (ok) {
        setTemporaryCopyStatus('copied');
      }
    } catch (err) {
      console.error('Error creating proxy:', err);
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to generate streaming URL. Please try again.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddToQueue = () => {
    addItem({
      itemId,
      name: itemName,
      contextLabel,
      videoBitrate,
      videoWidth,
      videoHeight,
      audioTracks,
      subtitles,
      selectedAudio,
      selectedSubtitle,
    });
    onClose();
  };

  const handleCopyClick = async () => {
    if (!generatedUrl) return;
    const ok = await copyTextToClipboard(generatedUrl, modalBodyRef.current, urlInputRef.current);
    setTemporaryCopyStatus(ok ? 'copied' : 'failed');
  };

  const selectedAudioTrack = audioTracks.find((t) => String(t.index) === selectedAudio);
  const selectedSubtitleTrack = subtitles.find((s) => String(s.index) === selectedSubtitle);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <ModalContent>
        <ModalHeader>
          <h2 className="text-xl font-bold">Stream Options</h2>
        </ModalHeader>

        <ModalBody ref={modalBodyRef}>
          <div className="mb-2">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold text-base">{itemName}</h3>
              <ResolutionBadgePill width={videoWidth} height={videoHeight} />
            </div>
            {!generatedUrl && (
              <p className="text-sm text-gray-400 mt-1">
                Choose your audio, subtitle, and stream format, then click Confirm to generate the link.
              </p>
            )}
          </div>

          {error && (
            <div className="mb-2 p-3 bg-red-900/20 border border-red-600 rounded-lg" role="alert">
              <p className="text-red-400 text-sm">{error}</p>
            </div>
          )}

          {!generatedUrl ? (
            <div className="space-y-4">
              <div>
                <label
                  htmlFor="audio-track-select"
                  className="block text-sm font-medium text-gray-200 mb-1.5"
                >
                  Audio Track
                </label>
                <select
                  id="audio-track-select"
                  value={selectedAudio}
                  disabled={isSubmitting || streamFormat === 'direct'}
                  onChange={(e) => setSelectedAudio(e.target.value)}
                  className="w-full px-3 py-2.5 bg-gray-800 border border-gray-600 hover:border-gray-500 focus:border-blue-500 focus:outline-none rounded-lg text-sm text-white disabled:opacity-50"
                >
                  <option value="">Default Audio</option>
                  {audioTracks.map((track) => (
                    <option key={track.index} value={String(track.index)}>
                      {formatAudioLabel(track)}
                    </option>
                  ))}
                </select>
                {audioTracks.length === 0 && (
                  <p className="text-xs text-gray-400 mt-1">
                    No separate audio tracks reported; Jellyfin default audio will be used.
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="subtitle-track-select"
                  className="block text-sm font-medium text-gray-200 mb-1.5"
                >
                  Subtitle Track
                </label>
                <select
                  id="subtitle-track-select"
                  value={selectedSubtitle}
                  disabled={isSubmitting}
                  onChange={(e) => handleSubtitleChange(e.target.value)}
                  className="w-full px-3 py-2.5 bg-gray-800 border border-gray-600 hover:border-gray-500 focus:border-blue-500 focus:outline-none rounded-lg text-sm text-white disabled:opacity-50"
                >
                  <option value="">No Subtitles</option>
                  {subtitles.map((subtitle) => (
                    <option key={subtitle.index} value={String(subtitle.index)}>
                      {formatSubtitleLabel(subtitle)}
                    </option>
                  ))}
                </select>
                {subtitles.length === 0 ? (
                  <p className="text-xs text-gray-400 mt-1">
                    No subtitle tracks available for this item.
                  </p>
                ) : (
                  <label className="mt-2.5 flex items-start gap-2.5 text-sm text-gray-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={bakeSubtitles}
                      disabled={isSubmitting || selectedSubtitle === ''}
                      onChange={(e) => handleBakeToggle(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-gray-600 bg-gray-800 text-blue-600 focus:ring-blue-500 disabled:opacity-40"
                    />
                    <span className={selectedSubtitle === '' ? 'text-gray-500' : ''}>
                      <span className="font-medium">Bake subtitles into video (burn-in)</span>
                      <span className="block text-xs text-gray-400">
                        Hardcodes SRT, ASS/SSA, PGS, or VobSub directly into the video frames so VRChat displays them (forces H.264 transcoding). On HLS streams, unchecking this drops subtitles to prevent FFmpeg fMP4/TS muxing crashes.
                      </span>
                    </span>
                  </label>
                )}
              </div>

              <div>
                <label
                  htmlFor="stream-mode-select"
                  className="block text-sm font-medium text-gray-200 mb-1.5"
                >
                  Stream Format
                </label>
                <select
                  id="stream-mode-select"
                  value={streamFormat}
                  disabled={isSubmitting}
                  onChange={(e) => setStreamFormat(e.target.value as StreamFormat)}
                  className="w-full px-3 py-2.5 bg-gray-800 border border-gray-600 hover:border-gray-500 focus:border-blue-500 focus:outline-none rounded-lg text-sm text-white disabled:opacity-50"
                >
                  <option value="hls-mp4">Seekable HLS — fMP4 (.m3u8) (Recommended for AVPro)</option>
                  <option value="hls-ts">Seekable HLS — MPEG-TS (.m3u8) (AVPro Fallback)</option>
                  <option value="direct" disabled={selectedSubtitle !== '' && bakeSubtitles}>
                    Direct Play MP4 — Native Seeking (H.264/AAC MP4 only{selectedSubtitle !== '' && bakeSubtitles ? ' — unavailable while baking subtitles' : ''})
                  </option>
                  <option value="mp4">Transcoded MP4 — Unity Video Player (No Seeking)</option>
                </select>
                <p className="text-xs text-gray-400 mt-1">
                  {streamFormat === 'hls-mp4' &&
                    'Single-variant fMP4 HLS with preserved timestamps. In VRChat, use AVPro in Video mode (not Stream/Live mode) for timeline seeking.'}
                  {streamFormat === 'hls-ts' &&
                    'MPEG-TS HLS fallback if fMP4 stutters on your player. Use AVPro in Video mode.'}
                  {streamFormat === 'direct' &&
                    'Streams the original file with full HTTP Range seeking (works in both AVPro & Unity). File must already be H.264/AAC MP4; track overrides and burned subtitles are disabled.'}
                  {streamFormat === 'mp4' &&
                    'Transcoded progressive MP4 for worlds limited to Unity Video Player (cannot seek).'}
                </p>
              </div>

              {resolutionConfig.presets.length > 0 && (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="block text-sm font-medium text-gray-200">
                      Maximum Resolution
                    </span>
                    <span className="text-xs text-gray-400">
                      {streamFormat === 'direct'
                        ? 'Original (Direct Play)'
                        : resolutionConfig.sourceLabel
                          ? `Source: ${resolutionConfig.sourceLabel}`
                          : 'Resolution cap'}
                    </span>
                  </div>
                  <div className="flex gap-2" role="group" aria-label="Maximum Resolution">
                    {resolutionConfig.presets.map((preset) => {
                      const isActive = selectedResolution === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={isSubmitting || streamFormat === 'direct'}
                          onClick={() => setSelectedResolution(preset.id)}
                          className={`flex-1 py-2 px-3 rounded-lg text-sm font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                            isActive
                              ? 'bg-blue-600 border-blue-400 text-white'
                              : 'bg-gray-800 border-gray-600 hover:border-gray-500 text-gray-200 hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="stream-bitrate-slider"
                    className="block text-sm font-medium text-gray-200"
                  >
                    Maximum Video Bitrate
                  </label>
                  <span className="text-xs font-semibold text-blue-300 bg-blue-950/70 border border-blue-500/40 px-2 py-0.5 rounded-full">
                    {streamFormat === 'direct'
                      ? 'Original (Direct Play)'
                      : `${formatMbps(maxBitrateMbps)}${
                          bitrateConfig.sourceMaxMbps != null && maxBitrateMbps >= bitrateConfig.maxMbps
                            ? ' (Max)'
                            : ''
                        }`}
                  </span>
                </div>
                <input
                  id="stream-bitrate-slider"
                  type="range"
                  min={bitrateConfig.minMbps}
                  max={bitrateConfig.maxMbps}
                  step={bitrateConfig.stepMbps}
                  value={maxBitrateMbps}
                  disabled={isSubmitting || streamFormat === 'direct'}
                  onChange={(e) => setMaxBitrateMbps(Number(e.target.value))}
                  className="w-full accent-blue-500 cursor-pointer disabled:opacity-40"
                />
                <div className="flex justify-between text-[11px] text-gray-400 mt-1">
                  <span>{formatMbps(bitrateConfig.minMbps)}</span>
                  <span>
                    {bitrateConfig.sourceMaxMbps != null
                      ? `Source: ${formatMbps(bitrateConfig.sourceMaxMbps)}`
                      : 'Source bitrate unknown'}
                  </span>
                  <span>{formatMbps(bitrateConfig.maxMbps)}</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-4 bg-green-900/20 border border-green-600 rounded-lg">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-green-400">✓</span>
                  <span className="font-medium text-green-400">
                    {copyStatus === 'copied'
                      ? 'Copied to clipboard!'
                      : copyStatus === 'failed'
                        ? 'Select the box and press Ctrl+C to copy'
                        : 'URL generated successfully'}
                  </span>
                </div>
                <div className="text-xs text-gray-300 mb-3 space-y-0.5">
                  <p>
                    <span className="text-gray-400">Format:</span> {streamFormatLabel(streamFormat)}
                  </p>
                  {streamFormat !== 'direct' && (
                    <>
                      <p>
                        <span className="text-gray-400">Audio:</span>{' '}
                        {selectedAudioTrack ? formatAudioLabel(selectedAudioTrack) : 'Default Audio'}
                      </p>
                      <p>
                        <span className="text-gray-400">Subtitles:</span>{' '}
                        {selectedSubtitleTrack
                          ? `${formatSubtitleLabel(selectedSubtitleTrack)} (${
                              bakeSubtitles
                                ? 'Baked / Burned-in'
                                : streamFormat.startsWith('hls')
                                  ? 'Dropped — HLS requires burn-in'
                                  : 'Embedded'
                            })`
                          : 'No Subtitles'}
                      </p>
                      {resolutionConfig.presets.length > 0 && selectedResolution && (
                        <p>
                          <span className="text-gray-400">Max Resolution:</span>{' '}
                          {RESOLUTION_PRESETS[selectedResolution].label}
                        </p>
                      )}
                      <p>
                        <span className="text-gray-400">Max Bitrate:</span> {formatMbps(maxBitrateMbps)}
                      </p>
                    </>
                  )}
                </div>
                <p className="text-sm text-gray-300 mb-2">
                  {streamFormat.startsWith('hls')
                    ? 'Paste into VRChat AVPro in Video mode (not Stream/Live mode) to enable seeking:'
                    : 'Use this URL in VRChat or your preferred video player:'}
                </p>
                <div className="flex gap-2">
                  <input
                    ref={urlInputRef}
                    type="text"
                    value={generatedUrl}
                    readOnly
                    className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded text-sm font-mono"
                    onClick={(e) => (e.target as HTMLInputElement).select()}
                  />
                  <button
                    type="button"
                    onClick={handleCopyClick}
                    className={`px-3 py-2 rounded text-sm font-medium transition-colors cursor-pointer ${
                      copyStatus === 'copied'
                        ? 'bg-green-600 text-white'
                        : 'bg-blue-600 hover:bg-blue-500 text-white'
                    }`}
                  >
                    {copyStatus === 'copied' ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </ModalBody>

        <ModalFooter>
          {!generatedUrl ? (
            <>
              <Button variant="flat" onPress={handleAddToQueue} isDisabled={isSubmitting}>
                + Add to Queue
              </Button>
              <Button variant="ghost" onPress={onClose} isDisabled={isSubmitting}>
                Cancel
              </Button>
              <Button color="primary" isLoading={isSubmitting} onPress={handleConfirm}>
                Confirm
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="flat"
                onPress={() => {
                  setGeneratedUrl('');
                  setCopyStatus('idle');
                }}
              >
                Change Options
              </Button>
              <Button variant="ghost" onPress={onClose}>
                Close
              </Button>
            </>
          )}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

export default SubtitleModal;
