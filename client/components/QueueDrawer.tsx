// client/components/QueueDrawer.tsx

import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Modal, ModalContent, ModalHeader, ModalBody, ModalFooter, Button } from '@heroui/react';
import { useQueue } from '../context/QueueContext';
import { copyTextToClipboard } from '../utils/clipboard';
import { ResolutionBadgePill } from './PosterCard';
import {
  RESOLUTION_PRESETS,
  ResolutionPresetId,
  StreamFormat,
  collectBulkAudioOptions,
  collectBulkSubtitleOptions,
  computeBitrateSliderConfig,
  computeResolutionPresetsConfig,
  formatAudioLabel,
  formatMbps,
  formatRequestOptions,
  formatSubtitleLabel,
  getLanguageFlag,
  pickStreamPath,
  streamFormatLabel,
} from '../utils/tracks';

interface GeneratedQueueResult {
  id: string;
  playlistUrl: string;
  segmentLength?: number | null;
  items: Array<{
    proxyId: string;
    name: string;
    subtitle?: string;
    url: string;
  }>;
}

interface QueuePrewarmStatus {
  state: 'ready' | 'building' | 'idle' | 'error';
  completed: number;
  total: number;
  segmentCount?: number;
  uncompressedBytes?: number;
  gzipBytes?: number;
  error?: string;
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function QueueDrawer() {
  const {
    items,
    isOpen,
    setIsOpen,
    toastMessage,
    removeItem,
    moveItem,
    updateItemTracks,
    applyAudioLanguageToAll,
    applySubtitleLanguageToAll,
    applyItemTracksToAll,
    shuffleQueue,
    clearQueue,
  } = useQueue();

  const bitrateConfig = useMemo(
    () => computeBitrateSliderConfig(items.map((it) => it.videoBitrate)),
    [items],
  );
  const resolutionConfig = useMemo(
    () =>
      computeResolutionPresetsConfig(
        items.map((it) => ({ width: it.videoWidth, height: it.videoHeight })),
      ),
    [items],
  );
  const [streamFormat, setStreamFormat] = useState<StreamFormat>('hls-ts');
  const [bakeSubtitles, setBakeSubtitles] = useState<boolean>(true);
  const [selectedResolution, setSelectedResolution] = useState<ResolutionPresetId | null>(
    resolutionConfig.defaultPreset,
  );
  const [hasCustomResolution, setHasCustomResolution] = useState<boolean>(false);
  const [maxBitrateMbps, setMaxBitrateMbps] = useState<number>(bitrateConfig.defaultMbps);
  const [hasCustomBitrate, setHasCustomBitrate] = useState<boolean>(false);
  const [bulkAudio, setBulkAudio] = useState<string>('');
  const [bulkSubtitle, setBulkSubtitle] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<GeneratedQueueResult | null>(null);
  const [prewarmStatus, setPrewarmStatus] = useState<QueuePrewarmStatus | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const playlistInputRef = useRef<HTMLInputElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!hasCustomBitrate) {
      setMaxBitrateMbps(bitrateConfig.defaultMbps);
    } else {
      setMaxBitrateMbps((prev) => Math.min(Math.max(prev, bitrateConfig.minMbps), bitrateConfig.maxMbps));
    }
  }, [bitrateConfig.defaultMbps, bitrateConfig.minMbps, bitrateConfig.maxMbps, hasCustomBitrate]);

  useEffect(() => {
    if (resolutionConfig.presets.length === 0) {
      setSelectedResolution(null);
      return;
    }
    if (!hasCustomResolution) {
      setSelectedResolution(resolutionConfig.defaultPreset);
    } else {
      setSelectedResolution((prev) =>
        prev && resolutionConfig.presets.some((p) => p.id === prev)
          ? prev
          : resolutionConfig.defaultPreset,
      );
    }
  }, [resolutionConfig.defaultPreset, resolutionConfig.presets, hasCustomResolution]);

  useEffect(() => {
    if (!isOpen) {
      setError(null);
      setCopiedKey(null);
    }
  }, [isOpen]);

  // Poll pre-warm progress so the user sees when massive playlists are cached in RAM for instant VRChat load
  useEffect(() => {
    if (!isOpen || !generated) {
      setPrewarmStatus(null);
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const res = await fetch(`/queues/${encodeURIComponent(generated.id)}/status`);
        if (!res.ok || cancelled) return;
        const status: QueuePrewarmStatus = await res.json();
        if (cancelled) return;
        setPrewarmStatus(status);
        if (status.state === 'building' || status.state === 'idle') {
          timer = setTimeout(poll, 750);
        }
      } catch {
        // Ignore transient poll errors; playlist still works on demand
      }
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [isOpen, generated]);

  const markCopied = (key: string) => {
    setCopiedKey(key);
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = setTimeout(() => setCopiedKey(null), 2500);
  };

  const bulkAudioOptions = useMemo(() => collectBulkAudioOptions(items), [items]);
  const bulkSubtitleOptions = useMemo(() => collectBulkSubtitleOptions(items), [items]);

  const maxAudioTrackCount = useMemo(
    () => items.reduce((max, it) => Math.max(max, it.audioTracks.length), 0),
    [items],
  );
  const maxSubtitleTrackCount = useMemo(
    () => items.reduce((max, it) => Math.max(max, it.subtitles.length), 0),
    [items],
  );

  const audioLanguages = useMemo(() => {
    const langs = new Set<string>();
    for (const item of items) {
      for (const track of item.audioTracks) {
        if (track.language && track.language !== 'Unknown') {
          langs.add(track.language.toLowerCase());
        }
      }
    }
    return Array.from(langs).sort();
  }, [items]);

  const subtitleLanguages = useMemo(() => {
    const langs = new Set<string>();
    for (const item of items) {
      for (const sub of item.subtitles) {
        if (sub.language && sub.language !== 'Unknown') {
          langs.add(sub.language.toLowerCase());
        }
      }
    }
    return Array.from(langs).sort();
  }, [items]);

  const handleClearAndClose = () => {
    clearQueue();
    setGenerated(null);
    setPrewarmStatus(null);
    setBulkAudio('');
    setBulkSubtitle('');
    setHasCustomBitrate(false);
    setHasCustomResolution(false);
    setError(null);
    setIsOpen(false);
  };

  const handleBulkAudioChange = (value: string) => {
    setBulkAudio(value);
    if (value) {
      applyAudioLanguageToAll(value);
    }
  };

  const hasAnyQueuedSubtitles = items.some((item) => item.selectedSubtitle !== '');

  const handleBulkSubtitleChange = (value: string) => {
    setBulkSubtitle(value);
    if (value) {
      applySubtitleLanguageToAll(value);
      if (value !== '__none__' && bakeSubtitles && streamFormat === 'direct') {
        setStreamFormat('hls-ts');
      }
    }
  };

  const handleConfirmQueue = async () => {
    if (items.length === 0) return;
    setIsSubmitting(true);
    setError(null);

    try {
      const effectiveFormat: StreamFormat =
        hasAnyQueuedSubtitles && bakeSubtitles && streamFormat === 'direct'
          ? 'hls-ts'
          : streamFormat;
      if (effectiveFormat !== streamFormat) {
        setStreamFormat(effectiveFormat);
      }
      const formatOpts = formatRequestOptions(effectiveFormat);
      const activeResolutionPreset =
        effectiveFormat !== 'direct' && resolutionConfig.presets.length > 0 && selectedResolution
          ? RESOLUTION_PRESETS[selectedResolution]
          : null;
      const contexts = items.map((it) => (it.contextLabel || '').trim()).filter(Boolean);
      const uniqueContexts = new Set(contexts);
      const prefixes = items
        .map((it) => (it.contextLabel || '').split(' · ')[0].trim())
        .filter(Boolean);
      const uniquePrefixes = new Set(prefixes);
      let queueName: string;
      if (contexts.length === items.length && uniqueContexts.size === 1) {
        queueName = contexts[0];
      } else if (prefixes.length === items.length && uniquePrefixes.size === 1) {
        queueName = prefixes[0];
      } else if (items.length === 1) {
        queueName = items[0].name;
      } else {
        queueName = `${items[0].name} Queue`;
      }
      const response = await fetch('/queues', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: queueName,
          ...formatOpts,
          bakeSubtitles,
          subtitleMethod: bakeSubtitles ? 'Encode' : effectiveFormat.startsWith('hls') ? 'Drop' : 'Embed',
          videoBitrate: effectiveFormat === 'direct' ? undefined : Math.round(maxBitrateMbps * 1_000_000),
          maxWidth: activeResolutionPreset?.maxWidth,
          maxHeight: activeResolutionPreset?.maxHeight,
          items: items.map((item) => ({
            itemId: item.itemId,
            name: item.name,
            subtitle: item.contextLabel,
            audioStreamIndex: item.selectedAudio === '' ? null : Number(item.selectedAudio),
            subtitleStreamIndex: item.selectedSubtitle === '' ? null : Number(item.selectedSubtitle),
          })),
        }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || `Failed to generate queue (${response.status})`);
      }

      const data = await response.json();
      const origin = window.location.origin;
      const playlistUrl = `${origin}${data.playlistPath}`;
      const result: GeneratedQueueResult = {
        id: data.id,
        playlistUrl,
        segmentLength: data.segmentLength ?? null,
        items: (data.items || []).map((entry: any) => ({
          proxyId: entry.proxyId,
          name: entry.name,
          subtitle: entry.subtitle,
          url: `${origin}${pickStreamPath(effectiveFormat, entry)}`,
        })),
      };

      setGenerated(result);
    } catch (err) {
      console.error('Error generating queue:', err);
      setError(err instanceof Error ? err.message : 'Failed to generate queue.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopy = async (key: string, text: string, inputEl?: HTMLInputElement | null) => {
    const ok = await copyTextToClipboard(text, modalBodyRef.current, inputEl);
    if (ok) markCopied(key);
  };

  return (
    <>
      {/* Toast notification when adding episodes/seasons */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-20 right-5 z-50 bg-gray-800 border border-blue-500 text-white text-sm px-4 py-2.5 rounded-lg shadow-xl"
        >
          {toastMessage}
        </div>
      )}

      {/* Floating Queue Button */}
      {items.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setGenerated(null);
            setIsOpen(true);
          }}
          className="fixed bottom-5 right-5 z-40 flex items-center gap-2 bg-blue-600 hover:bg-blue-500 text-white font-semibold px-4 py-3 rounded-full shadow-xl border border-blue-400/40 cursor-pointer transition-colors"
        >
          <span>Queue</span>
          <span className="bg-white text-blue-700 text-xs font-bold px-2 py-0.5 rounded-full">
            {items.length}
          </span>
        </button>
      )}

      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        size="3xl"
        scrollBehavior="inside"
      >
        <ModalContent>
          <ModalHeader>
            <div className="flex items-center justify-between w-full pr-6">
              <h2 className="text-xl font-bold">
                {generated ? `Queue Ready (${generated.items.length} items)` : `Playback Queue (${items.length})`}
              </h2>
            </div>
          </ModalHeader>

          <ModalBody ref={modalBodyRef}>
            {error && (
              <div className="mb-3 p-3 bg-red-900/20 border border-red-600 rounded-lg" role="alert">
                <p className="text-red-400 text-sm">{error}</p>
              </div>
            )}

            {!generated ? (
              items.length === 0 ? (
                <div className="text-center py-8 text-gray-400">
                  <p>Your queue is empty.</p>
                  <p className="text-sm mt-1">
                    Use <strong>+ Queue</strong> on movies, episodes, or seasons to build a playlist.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Bulk track & format settings */}
                  <div className="p-3.5 bg-gray-800/80 border border-gray-700 rounded-lg space-y-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                      Apply to All Queued Items
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label
                          htmlFor="queue-bulk-audio"
                          className="block text-xs font-medium text-gray-300 mb-1"
                        >
                          Audio Track (All)
                        </label>
                        <select
                          id="queue-bulk-audio"
                          value={bulkAudio}
                          onChange={(e) => handleBulkAudioChange(e.target.value)}
                          className="w-full px-2.5 py-2 bg-gray-900 border border-gray-600 rounded-lg text-xs text-white"
                        >
                          <option value="">Keep per-item selection</option>
                          <option value="__default__">Reset all to Default Audio</option>
                          {bulkAudioOptions.length > 0 && (
                            <optgroup label="By Track Name">
                              {bulkAudioOptions.map((opt) => (
                                <option key={opt.key} value={`__key__:${opt.key}`}>
                                  {opt.label} ({opt.count}/{items.length})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {audioLanguages.length > 0 && (
                            <optgroup label="By Language">
                              {audioLanguages.map((lang) => (
                                <option key={lang} value={`__lang__:${lang}`}>
                                  {getLanguageFlag(lang)} Any {lang.toUpperCase()}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {maxAudioTrackCount > 1 && (
                            <optgroup label="By Track Position">
                              {Array.from({ length: Math.min(maxAudioTrackCount, 12) }, (_, pos) => (
                                <option key={pos} value={`__pos__:${pos}`}>
                                  Audio Track #{pos + 1}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="queue-bulk-sub"
                          className="block text-xs font-medium text-gray-300 mb-1"
                        >
                          Subtitle Track (All)
                        </label>
                        <select
                          id="queue-bulk-sub"
                          value={bulkSubtitle}
                          onChange={(e) => handleBulkSubtitleChange(e.target.value)}
                          className="w-full px-2.5 py-2 bg-gray-900 border border-gray-600 rounded-lg text-xs text-white"
                        >
                          <option value="">Keep per-item selection</option>
                          <option value="__none__">No Subtitles (all)</option>
                          {bulkSubtitleOptions.length > 0 && (
                            <optgroup label="By Track Name">
                              {bulkSubtitleOptions.map((opt) => (
                                <option key={opt.key} value={`__key__:${opt.key}`}>
                                  {opt.label} ({opt.count}/{items.length})
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {subtitleLanguages.length > 0 && (
                            <optgroup label="By Language">
                              {subtitleLanguages.map((lang) => (
                                <option key={lang} value={`__lang__:${lang}`}>
                                  {getLanguageFlag(lang)} Any {lang.toUpperCase()}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {maxSubtitleTrackCount > 1 && (
                            <optgroup label="By Track Position">
                              {Array.from({ length: Math.min(maxSubtitleTrackCount, 12) }, (_, pos) => (
                                <option key={pos} value={`__pos__:${pos}`}>
                                  Subtitle Track #{pos + 1}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="queue-stream-format"
                          className="block text-xs font-medium text-gray-300 mb-1"
                        >
                          Stream Format
                        </label>
                        <select
                          id="queue-stream-format"
                          value={streamFormat}
                          onChange={(e) => setStreamFormat(e.target.value as StreamFormat)}
                          className="w-full px-2.5 py-2 bg-gray-900 border border-gray-600 rounded-lg text-xs text-white"
                        >
                          <option value="hls-ts">HLS MPEG-TS (.m3u8) — Recommended for Queues</option>
                          <option value="hls-mp4">HLS fMP4 (.m3u8) — AVPro Alt</option>
                          <option value="direct" disabled={hasAnyQueuedSubtitles && bakeSubtitles}>
                            Direct Play MP4 (Native Seek)
                          </option>
                          <option value="mp4">Transcoded MP4 (Unity)</option>
                        </select>
                      </div>
                    </div>

                    <label className="flex items-center gap-2 text-xs text-gray-200 cursor-pointer select-none pt-1">
                      <input
                        type="checkbox"
                        checked={bakeSubtitles}
                        onChange={(e) => {
                          setBakeSubtitles(e.target.checked);
                          if (e.target.checked && hasAnyQueuedSubtitles && streamFormat === 'direct') {
                            setStreamFormat('hls-ts');
                          }
                        }}
                        className="h-3.5 w-3.5 rounded border-gray-600 bg-gray-900 text-blue-600"
                      />
                      <span>
                        <strong>Bake subtitles into video (burn-in)</strong> for all queued items with a subtitle track selected (required for subtitles on HLS &amp; VRChat; unchecking drops subtitles on HLS)
                      </span>
                    </label>

                    {resolutionConfig.presets.length > 0 && (
                      <div className="pt-2 border-t border-gray-700/70">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="text-xs font-medium text-gray-300">
                            Maximum Resolution
                          </span>
                          <span className="text-[11px] text-gray-400">
                            {streamFormat === 'direct'
                              ? 'Original (Direct Play)'
                              : resolutionConfig.sourceLabel
                                ? `Highest in queue: ${resolutionConfig.sourceLabel}`
                                : 'Resolution cap'}
                          </span>
                        </div>
                        <div className="flex gap-2" role="group" aria-label="Queue Maximum Resolution">
                          {resolutionConfig.presets.map((preset) => {
                            const isActive = selectedResolution === preset.id;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                disabled={isSubmitting || streamFormat === 'direct'}
                                onClick={() => {
                                  setHasCustomResolution(true);
                                  setSelectedResolution(preset.id);
                                }}
                                className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                  isActive
                                    ? 'bg-blue-600 border-blue-400 text-white'
                                    : 'bg-gray-900 border-gray-600 hover:border-gray-500 text-gray-200 hover:text-white'
                                }`}
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="pt-2 border-t border-gray-700/70">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label
                          htmlFor="queue-bitrate-slider"
                          className="text-xs font-medium text-gray-300"
                        >
                          Maximum Video Bitrate
                        </label>
                        <span className="text-[11px] font-semibold text-blue-300 bg-blue-950/70 border border-blue-500/40 px-2 py-0.5 rounded-full">
                          {streamFormat === 'direct'
                            ? 'Original (Direct Play)'
                            : `${formatMbps(maxBitrateMbps)}${
                                bitrateConfig.sourceMaxMbps != null && maxBitrateMbps >= bitrateConfig.maxMbps
                                  ? ' (Queue Max)'
                                  : ''
                              }`}
                        </span>
                      </div>
                      <input
                        id="queue-bitrate-slider"
                        type="range"
                        min={bitrateConfig.minMbps}
                        max={bitrateConfig.maxMbps}
                        step={bitrateConfig.stepMbps}
                        value={maxBitrateMbps}
                        disabled={isSubmitting || streamFormat === 'direct'}
                        onChange={(e) => {
                          setHasCustomBitrate(true);
                          setMaxBitrateMbps(Number(e.target.value));
                        }}
                        className="w-full accent-blue-500 cursor-pointer disabled:opacity-40"
                      />
                      <div className="flex justify-between text-[11px] text-gray-400 mt-0.5">
                        <span>{formatMbps(bitrateConfig.minMbps)}</span>
                        <span>
                          {bitrateConfig.sourceMaxMbps != null
                            ? `Highest in queue: ${formatMbps(bitrateConfig.sourceMaxMbps)}`
                            : 'Source bitrate unknown'}
                        </span>
                        <span>{formatMbps(bitrateConfig.maxMbps)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Queued items list */}
                  <div className="space-y-2.5">
                    {items.map((item, idx) => (
                      <div
                        key={item.uid}
                        className="queue-row p-3 bg-gray-800 border border-gray-700 rounded-lg space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-white flex items-center gap-1.5 min-w-0">
                              <span className="text-gray-400 shrink-0">#{idx + 1}</span>
                              <span className="truncate">{item.name}</span>
                              <ResolutionBadgePill
                                width={item.videoWidth}
                                height={item.videoHeight}
                                className="shrink-0"
                              />
                            </p>
                            {item.contextLabel && (
                              <p className="text-xs text-gray-400 truncate">{item.contextLabel}</p>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {items.length > 1 && (
                              <button
                                type="button"
                                title="Apply this item's audio & subtitle tracks to all queued items"
                                onClick={() => {
                                  applyItemTracksToAll(item.uid);
                                  if (item.selectedSubtitle !== '' && bakeSubtitles && streamFormat === 'direct') {
                                    setStreamFormat('hls-ts');
                                  }
                                }}
                                className="px-2 py-1 text-[11px] bg-blue-900/50 hover:bg-blue-700 text-blue-200 hover:text-white rounded cursor-pointer"
                              >
                                Apply to all
                              </button>
                            )}
                            <button
                              type="button"
                              aria-label="Move up"
                              disabled={idx === 0}
                              onClick={() => moveItem(idx, -1)}
                              className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 disabled:opacity-30 rounded text-white cursor-pointer"
                            >
                              ↑
                            </button>
                            <button
                              type="button"
                              aria-label="Move down"
                              disabled={idx === items.length - 1}
                              onClick={() => moveItem(idx, 1)}
                              className="px-2 py-1 text-xs bg-gray-700 hover:bg-gray-600 disabled:opacity-30 rounded text-white cursor-pointer"
                            >
                              ↓
                            </button>
                            <button
                              type="button"
                              aria-label="Remove from queue"
                              onClick={() => removeItem(item.uid)}
                              className="px-2 py-1 text-xs bg-red-900/50 hover:bg-red-800 text-red-200 rounded cursor-pointer"
                            >
                              ✕
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <select
                            aria-label={`Audio track for ${item.name}`}
                            value={item.selectedAudio}
                            onChange={(e) =>
                              updateItemTracks(item.uid, e.target.value, item.selectedSubtitle)
                            }
                            className="w-full px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-white"
                          >
                            <option value="">Default Audio</option>
                            {item.audioTracks.map((track) => (
                              <option key={track.index} value={String(track.index)}>
                                {formatAudioLabel(track)}
                              </option>
                            ))}
                          </select>

                          <select
                            aria-label={`Subtitle track for ${item.name}`}
                            value={item.selectedSubtitle}
                            onChange={(e) => {
                              const nextSub = e.target.value;
                              updateItemTracks(item.uid, item.selectedAudio, nextSub);
                              if (nextSub !== '' && bakeSubtitles && streamFormat === 'direct') {
                                setStreamFormat('hls-ts');
                              }
                            }}
                            className="w-full px-2 py-1.5 bg-gray-900 border border-gray-600 rounded text-xs text-white"
                          >
                            <option value="">No Subtitles</option>
                            {item.subtitles.map((sub) => (
                              <option key={sub.index} value={String(sub.index)}>
                                {formatSubtitleLabel(sub)}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )
            ) : (
              <div className="space-y-5">
                {/* Option 1: Single Continuous HLS Playlist */}
                <div className="p-4 bg-green-900/20 border border-green-600 rounded-lg space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold text-green-400 text-sm">
                      Option 1: Single Continuous Playlist URL (Auto-plays all {generated.items.length} items)
                    </h3>
                    {prewarmStatus && (
                      <span
                        className={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                          prewarmStatus.state === 'ready'
                            ? 'bg-green-900/60 text-green-300 border border-green-500/40'
                            : prewarmStatus.state === 'error'
                              ? 'bg-yellow-900/50 text-yellow-300 border border-yellow-500/40'
                              : 'bg-blue-900/60 text-blue-200 border border-blue-500/40 animate-pulse'
                        }`}
                      >
                        {prewarmStatus.state === 'ready' && prewarmStatus.segmentCount != null
                          ? `✓ Cached & ready (${prewarmStatus.segmentCount.toLocaleString()} segments · ${formatBytesShort(prewarmStatus.gzipBytes || prewarmStatus.uncompressedBytes || 0)})`
                          : prewarmStatus.state === 'error'
                            ? 'Will build on first VRChat load'
                            : `Pre-building (${prewarmStatus.completed}/${prewarmStatus.total})...`}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-300">
                    Paste this single `.m3u8` URL into a VRChat AVPro player to play every queued episode back-to-back automatically
                    {generated.segmentLength
                      ? ` (optimized with ${generated.segmentLength}s segments & compacted URLs for fast loading)`
                      : ''}
                    :
                  </p>
                  <div className="flex gap-2">
                    <input
                      ref={playlistInputRef}
                      type="text"
                      readOnly
                      value={generated.playlistUrl}
                      onClick={(e) => (e.target as HTMLInputElement).select()}
                      className="flex-1 px-3 py-2 bg-gray-800 border border-gray-600 rounded text-xs font-mono text-white"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('playlist', generated.playlistUrl, playlistInputRef.current)}
                      className={`px-3 py-2 rounded text-xs font-medium cursor-pointer transition-colors ${
                        copiedKey === 'playlist'
                          ? 'bg-green-600 text-white'
                          : 'bg-blue-600 hover:bg-blue-500 text-white'
                      }`}
                    >
                      {copiedKey === 'playlist' ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                </div>

                {/* Option 2: Individual URLs for VRChat Players with Native Queues (ProTV / VizVid) */}
                <div className="p-4 bg-gray-800/80 border border-gray-700 rounded-lg space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-white text-sm">
                        Option 2: Individual Stream URLs ({streamFormatLabel(streamFormat)})
                      </h3>
                      <p className="text-xs text-gray-400">
                        For VRChat video players with a built-in queue (ProTV, VizVid, Popcorn Palace).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopy(
                          'all-urls',
                          generated.items.map((item) => item.url).join('\n'),
                        )
                      }
                      className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer transition-colors ${
                        copiedKey === 'all-urls'
                          ? 'bg-green-600 text-white'
                          : 'bg-blue-600 hover:bg-blue-500 text-white'
                      }`}
                    >
                      {copiedKey === 'all-urls' ? 'Copied All!' : 'Copy All URLs'}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {generated.items.map((entry, idx) => (
                      <div
                        key={entry.proxyId}
                        className="flex items-center gap-2 p-2 bg-gray-900 border border-gray-700 rounded"
                      >
                        <span className="text-xs text-gray-400 w-6 text-right shrink-0">
                          {idx + 1}.
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-medium text-white truncate">{entry.name}</p>
                          <p className="text-[11px] font-mono text-gray-400 truncate">{entry.url}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopy(entry.proxyId, entry.url)}
                          className={`px-2.5 py-1.5 rounded text-xs font-medium shrink-0 cursor-pointer transition-colors ${
                            copiedKey === entry.proxyId
                              ? 'bg-green-600 text-white'
                              : 'bg-gray-700 hover:bg-gray-600 text-white'
                          }`}
                        >
                          {copiedKey === entry.proxyId ? 'Copied!' : 'Copy'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </ModalBody>

          <ModalFooter>
            {!generated ? (
              <>
                {items.length > 1 && (
                  <Button variant="flat" onPress={shuffleQueue} isDisabled={isSubmitting}>
                    🔀 Shuffle
                  </Button>
                )}
                {items.length > 0 && (
                  <Button variant="flat" color="danger" onPress={handleClearAndClose} isDisabled={isSubmitting}>
                    Clear &amp; Close
                  </Button>
                )}
                <Button variant="ghost" onPress={() => setIsOpen(false)} isDisabled={isSubmitting}>
                  Close
                </Button>
                <Button
                  color="primary"
                  isDisabled={items.length === 0}
                  isLoading={isSubmitting}
                  onPress={handleConfirmQueue}
                >
                  Confirm Queue ({items.length})
                </Button>
              </>
            ) : (
              <>
                <Button variant="flat" color="danger" onPress={handleClearAndClose}>
                  Clear &amp; Close
                </Button>
                <Button variant="flat" onPress={() => setGenerated(null)}>
                  Edit Queue
                </Button>
                <Button variant="ghost" onPress={() => setIsOpen(false)}>
                  Close
                </Button>
              </>
            )}
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}

export default QueueDrawer;
