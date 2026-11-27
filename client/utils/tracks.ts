// client/utils/tracks.ts

export interface SubtitleTrack {
  index: number;
  language: string;
  title?: string;
  displayTitle?: string;
  codec?: string;
  isDefault?: boolean;
  isForced?: boolean;
  isExternal?: boolean;
  isText?: boolean;
}

export interface AudioTrack {
  index: number;
  language: string;
  title?: string;
  displayTitle?: string;
  codec?: string;
  channels?: number;
  channelLayout?: string;
  isDefault?: boolean;
}

export type StreamFormat = 'hls-mp4' | 'hls-ts' | 'direct' | 'mp4';

const FLAG_MAP: Record<string, string> = {
  en: '🇺🇸',
  eng: '🇺🇸',
  es: '🇪🇸',
  spa: '🇪🇸',
  fr: '🇫🇷',
  fre: '🇫🇷',
  fra: '🇫🇷',
  de: '🇩🇪',
  ger: '🇩🇪',
  deu: '🇩🇪',
  it: '🇮🇹',
  ita: '🇮🇹',
  pt: '🇵🇹',
  por: '🇵🇹',
  ru: '🇷🇺',
  rus: '🇷🇺',
  ja: '🇯🇵',
  jpn: '🇯🇵',
  ko: '🇰🇷',
  kor: '🇰🇷',
  zh: '🇨🇳',
  chi: '🇨🇳',
  zho: '🇨🇳',
  ar: '🇸🇦',
  ara: '🇸🇦',
  hi: '🇮🇳',
  hin: '🇮🇳',
  nl: '🇳🇱',
  dut: '🇳🇱',
  nld: '🇳🇱',
  pl: '🇵🇱',
  pol: '🇵🇱',
  sv: '🇸🇪',
  swe: '🇸🇪',
  tr: '🇹🇷',
  tur: '🇹🇷',
};

export function getLanguageFlag(language?: string): string {
  if (!language) return '🏳️';
  return FLAG_MAP[language.toLowerCase()] || '🏳️';
}

export interface PreferredLanguageOption {
  code: string;
  label: string;
  flag: string;
  aliases: string[];
  nameRegex: RegExp;
}

export const PREFERRED_AUDIO_LANGUAGES: PreferredLanguageOption[] = [
  { code: 'eng', label: 'English', flag: '🇺🇸', aliases: ['eng', 'en'], nameRegex: /\benglish\b/i },
  { code: 'jpn', label: 'Japanese', flag: '🇯🇵', aliases: ['jpn', 'ja', 'jap'], nameRegex: /\bjapanese\b/i },
  { code: 'spa', label: 'Spanish', flag: '🇪🇸', aliases: ['spa', 'es'], nameRegex: /\bspanish\b|\bespañol\b/i },
  { code: 'fre', label: 'French', flag: '🇫🇷', aliases: ['fre', 'fra', 'fr'], nameRegex: /\bfrench\b|\bfrançais\b/i },
  { code: 'ger', label: 'German', flag: '🇩🇪', aliases: ['ger', 'deu', 'de'], nameRegex: /\bgerman\b|\bdeutsch\b/i },
  { code: 'ita', label: 'Italian', flag: '🇮🇹', aliases: ['ita', 'it'], nameRegex: /\bitalian\b|\bitaliano\b/i },
  { code: 'por', label: 'Portuguese', flag: '🇵🇹', aliases: ['por', 'pt'], nameRegex: /\bportuguese\b|\bportuguês\b/i },
  { code: 'kor', label: 'Korean', flag: '🇰🇷', aliases: ['kor', 'ko'], nameRegex: /\bkorean\b/i },
  { code: 'chi', label: 'Chinese', flag: '🇨🇳', aliases: ['chi', 'zho', 'zh'], nameRegex: /\bchinese\b|\bmandarin\b|\bcantonese\b/i },
  { code: 'rus', label: 'Russian', flag: '🇷🇺', aliases: ['rus', 'ru'], nameRegex: /\brussian\b/i },
  { code: 'ara', label: 'Arabic', flag: '🇸🇦', aliases: ['ara', 'ar'], nameRegex: /\barabic\b/i },
  { code: 'hin', label: 'Hindi', flag: '🇮🇳', aliases: ['hin', 'hi'], nameRegex: /\bhindi\b/i },
  { code: 'dut', label: 'Dutch', flag: '🇳🇱', aliases: ['dut', 'nld', 'nl'], nameRegex: /\bdutch\b|\bnederlands\b/i },
  { code: 'pol', label: 'Polish', flag: '🇵🇱', aliases: ['pol', 'pl'], nameRegex: /\bpolish\b|\bpolski\b/i },
  { code: 'swe', label: 'Swedish', flag: '🇸🇪', aliases: ['swe', 'sv'], nameRegex: /\bswedish\b|\bsvenska\b/i },
  { code: 'tur', label: 'Turkish', flag: '🇹🇷', aliases: ['tur', 'tr'], nameRegex: /\bturkish\b|\btürkçe\b/i },
];

/**
 * Picks the best initial audio track for a video:
 * - When `preferredLang` is set, prefers a track matching that language (preferring non-commentary
 *   and default tracks when multiple match).
 * - Falls back to the video's default track (`isDefault`) when `preferredLang` is empty (Not Set)
 *   or when no track matches the preferred language.
 */
export function pickPreferredAudioTrack(
  tracks: AudioTrack[],
  preferredLang?: string | null,
): AudioTrack | undefined {
  if (!tracks || tracks.length === 0) return undefined;
  const normalized = (preferredLang || '').trim().toLowerCase();

  if (normalized) {
    const preset = PREFERRED_AUDIO_LANGUAGES.find(
      (opt) => opt.code === normalized || opt.aliases.includes(normalized),
    );
    const aliasSet = new Set(preset ? preset.aliases : [normalized]);

    const matches = tracks.filter((t) => {
      const lang = (t.language || '').trim().toLowerCase();
      if (lang && aliasSet.has(lang)) return true;
      if (preset && (!lang || lang === 'unknown' || lang === 'und')) {
        const text = `${t.title || ''} ${t.displayTitle || ''}`;
        return preset.nameRegex.test(text);
      }
      return false;
    });

    if (matches.length > 0) {
      const isCommentary = (t: AudioTrack) =>
        /\bcommentary\b/i.test(`${t.title || ''} ${t.displayTitle || ''}`);
      return (
        matches.find((t) => t.isDefault && !isCommentary(t)) ||
        matches.find((t) => !isCommentary(t)) ||
        matches.find((t) => t.isDefault) ||
        matches[0]
      );
    }
  }

  return tracks.find((t) => t.isDefault);
}

export function formatAudioLabel(track: AudioTrack): string {
  const flag = getLanguageFlag(track.language);
  if (track.displayTitle) {
    return `${flag} ${track.displayTitle} (Track ${track.index})`;
  }
  const parts: string[] = [];
  if (track.title) parts.push(track.title);
  if (track.language && track.language !== 'Unknown') {
    parts.push(track.language.toUpperCase());
  } else if (parts.length === 0) {
    parts.push('Unknown Language');
  }
  if (track.codec) parts.push(track.codec.toUpperCase());
  if (track.channelLayout) {
    parts.push(track.channelLayout);
  } else if (track.channels) {
    parts.push(`${track.channels}ch`);
  }
  if (track.isDefault) parts.push('Default');
  return `${flag} ${parts.join(' · ')} (Track ${track.index})`;
}

export function formatSubtitleLabel(sub: SubtitleTrack): string {
  const flag = getLanguageFlag(sub.language);
  const badges: string[] = [];
  if (sub.isExternal) badges.push('External');
  if (sub.isText === false) badges.push('Image');
  const suffix = badges.length > 0 ? ` [${badges.join(', ')}]` : '';

  if (sub.displayTitle) {
    return `${flag} ${sub.displayTitle}${suffix} (Track ${sub.index})`;
  }
  const parts: string[] = [];
  if (sub.title) parts.push(sub.title);
  if (sub.language && sub.language !== 'Unknown') {
    parts.push(sub.language.toUpperCase());
  } else if (parts.length === 0) {
    parts.push('Unknown Language');
  }
  if (sub.codec) parts.push(sub.codec.toUpperCase());
  if (sub.isForced) parts.push('Forced');
  if (sub.isDefault) parts.push('Default');
  return `${flag} ${parts.join(' · ')}${suffix} (Track ${sub.index})`;
}

export function streamFormatLabel(format: StreamFormat): string {
  switch (format) {
    case 'hls-mp4':
      return 'Seekable HLS — fMP4 (.m3u8)';
    case 'hls-ts':
      return 'Seekable HLS — MPEG-TS (.m3u8)';
    case 'direct':
      return 'Direct Play MP4 (Native Seeking)';
    case 'mp4':
      return 'Transcoded MP4 (Unity Player / No Seeking)';
  }
}

export function formatRequestOptions(format: StreamFormat): {
  segmentContainer?: 'ts' | 'mp4';
  directPlay?: boolean;
} {
  if (format === 'hls-mp4') return { segmentContainer: 'mp4' };
  if (format === 'hls-ts') return { segmentContainer: 'ts' };
  if (format === 'direct') return { directPlay: true };
  return {};
}

export function pickStreamPath(
  format: StreamFormat,
  paths: { id?: string; proxyId?: string; hlsPath?: string; directPath?: string; streamPath?: string },
): string {
  const id = paths.id || paths.proxyId || '';
  if (format === 'hls-mp4' || format === 'hls-ts') {
    return paths.hlsPath || `/v/${id}/master.m3u8`;
  }
  if (format === 'direct') {
    return paths.directPath || `/v/${id}/direct.mp4`;
  }
  return paths.streamPath || `/v/${id}`;
}

function cleanTrackDisplayTitle(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/\s*[-·]\s*Default\b/gi, '')
    .replace(/\s*\(Default\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface BulkTrackOption {
  key: string;
  label: string;
  count: number;
  titleNorm: string;
  displayNorm: string;
  languageNorm: string;
  isForced?: boolean;
}

export function getAudioTrackKey(track: AudioTrack): string {
  const lang = (track.language || '').trim().toLowerCase();
  const title = (track.title || '').trim().toLowerCase();
  const display = cleanTrackDisplayTitle(track.displayTitle).toLowerCase();
  const codec = (track.codec || '').trim().toLowerCase();
  const ch = track.channelLayout?.toLowerCase() || (track.channels ? `${track.channels}ch` : '');
  if (title) return `t:${title}|l:${lang}`;
  if (display) return `d:${display}|l:${lang}`;
  return `l:${lang}|c:${codec}|ch:${ch}`;
}

export function getAudioTrackShortLabel(track: AudioTrack): string {
  const flag = getLanguageFlag(track.language);
  const cleanedDisplay = cleanTrackDisplayTitle(track.displayTitle);
  if (cleanedDisplay) return `${flag} ${cleanedDisplay}`;
  const parts: string[] = [];
  if (track.title) parts.push(track.title.trim());
  if (track.language && track.language !== 'Unknown') parts.push(track.language.toUpperCase());
  if (track.codec) parts.push(track.codec.toUpperCase());
  if (track.channelLayout) parts.push(track.channelLayout);
  else if (track.channels) parts.push(`${track.channels}ch`);
  return `${flag} ${parts.length > 0 ? parts.join(' · ') : 'Audio Track'}`;
}

export function getSubtitleTrackKey(sub: SubtitleTrack): string {
  const lang = (sub.language || '').trim().toLowerCase();
  const title = (sub.title || '').trim().toLowerCase();
  const display = cleanTrackDisplayTitle(sub.displayTitle).toLowerCase();
  const codec = (sub.codec || '').trim().toLowerCase();
  const forced = sub.isForced ? '1' : '0';
  if (title) return `t:${title}|l:${lang}|f:${forced}`;
  if (display) return `d:${display}|l:${lang}|f:${forced}`;
  return `l:${lang}|c:${codec}|f:${forced}`;
}

export function getSubtitleTrackShortLabel(sub: SubtitleTrack): string {
  const flag = getLanguageFlag(sub.language);
  const cleanedDisplay = cleanTrackDisplayTitle(sub.displayTitle);
  if (cleanedDisplay) return `${flag} ${cleanedDisplay}`;
  const parts: string[] = [];
  if (sub.title) parts.push(sub.title.trim());
  if (sub.language && sub.language !== 'Unknown') parts.push(sub.language.toUpperCase());
  if (sub.codec) parts.push(sub.codec.toUpperCase());
  if (sub.isForced) parts.push('Forced');
  return `${flag} ${parts.length > 0 ? parts.join(' · ') : 'Subtitle Track'}`;
}

export function collectBulkAudioOptions(items: Array<{ audioTracks: AudioTrack[] }>): BulkTrackOption[] {
  const map = new Map<string, BulkTrackOption>();
  for (const item of items) {
    const seenInItem = new Set<string>();
    for (const track of item.audioTracks) {
      const key = getAudioTrackKey(track);
      if (seenInItem.has(key)) continue;
      seenInItem.add(key);
      const existing = map.get(key);
      if (existing) {
        existing.count++;
      } else {
        map.set(key, {
          key,
          label: getAudioTrackShortLabel(track),
          count: 1,
          titleNorm: (track.title || '').trim().toLowerCase(),
          displayNorm: cleanTrackDisplayTitle(track.displayTitle).toLowerCase(),
          languageNorm: (track.language || '').trim().toLowerCase(),
        });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function collectBulkSubtitleOptions(items: Array<{ subtitles: SubtitleTrack[] }>): BulkTrackOption[] {
  const map = new Map<string, BulkTrackOption>();
  for (const item of items) {
    const seenInItem = new Set<string>();
    for (const sub of item.subtitles) {
      const key = getSubtitleTrackKey(sub);
      if (seenInItem.has(key)) continue;
      seenInItem.add(key);
      const existing = map.get(key);
      if (existing) {
        existing.count++;
      } else {
        map.set(key, {
          key,
          label: getSubtitleTrackShortLabel(sub),
          count: 1,
          titleNorm: (sub.title || '').trim().toLowerCase(),
          displayNorm: cleanTrackDisplayTitle(sub.displayTitle).toLowerCase(),
          languageNorm: (sub.language || '').trim().toLowerCase(),
          isForced: Boolean(sub.isForced),
        });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function findMatchingAudioTrack(
  tracks: AudioTrack[],
  selector: string,
  refTrack?: AudioTrack,
): AudioTrack | undefined {
  if (selector.startsWith('__pos__:')) {
    const pos = parseInt(selector.slice('__pos__:'.length), 10);
    return Number.isInteger(pos) && pos >= 0 ? tracks[pos] : undefined;
  }
  if (selector.startsWith('__lang__:')) {
    const lang = selector.slice('__lang__:'.length).toLowerCase();
    return tracks.find((t) => (t.language || '').trim().toLowerCase() === lang);
  }
  if (selector.startsWith('__key__:')) {
    const key = selector.slice('__key__:'.length);
    const exact = tracks.find((t) => getAudioTrackKey(t) === key);
    if (exact) return exact;
  }
  if (refTrack) {
    const refKey = getAudioTrackKey(refTrack);
    const exact = tracks.find((t) => getAudioTrackKey(t) === refKey);
    if (exact) return exact;
    const refTitle = (refTrack.title || '').trim().toLowerCase();
    if (refTitle) {
      const byTitle = tracks.find((t) => (t.title || '').trim().toLowerCase() === refTitle);
      if (byTitle) return byTitle;
    }
    const refDisplay = cleanTrackDisplayTitle(refTrack.displayTitle).toLowerCase();
    if (refDisplay) {
      const byDisplay = tracks.find(
        (t) => cleanTrackDisplayTitle(t.displayTitle).toLowerCase() === refDisplay,
      );
      if (byDisplay) return byDisplay;
    }
    const refLang = (refTrack.language || '').trim().toLowerCase();
    if (refLang && refLang !== 'unknown') {
      const byLang = tracks.find((t) => (t.language || '').trim().toLowerCase() === refLang);
      if (byLang) return byLang;
    }
    return undefined;
  }
  // Legacy plain language string
  const lower = selector.toLowerCase();
  return tracks.find((t) => (t.language || '').trim().toLowerCase() === lower);
}

export function findMatchingSubtitleTrack(
  subtitles: SubtitleTrack[],
  selector: string,
  refSub?: SubtitleTrack,
): SubtitleTrack | undefined {
  if (selector.startsWith('__pos__:')) {
    const pos = parseInt(selector.slice('__pos__:'.length), 10);
    return Number.isInteger(pos) && pos >= 0 ? subtitles[pos] : undefined;
  }
  if (selector.startsWith('__lang__:')) {
    const lang = selector.slice('__lang__:'.length).toLowerCase();
    // Prefer non-forced full subtitle track over forced signs/songs when choosing by language only
    return (
      subtitles.find((s) => (s.language || '').trim().toLowerCase() === lang && !s.isForced) ||
      subtitles.find((s) => (s.language || '').trim().toLowerCase() === lang)
    );
  }
  if (selector.startsWith('__key__:')) {
    const key = selector.slice('__key__:'.length);
    const exact = subtitles.find((s) => getSubtitleTrackKey(s) === key);
    if (exact) return exact;
  }
  if (refSub) {
    const refKey = getSubtitleTrackKey(refSub);
    const exact = subtitles.find((s) => getSubtitleTrackKey(s) === refKey);
    if (exact) return exact;
    const refTitle = (refSub.title || '').trim().toLowerCase();
    if (refTitle) {
      const byTitle = subtitles.find((s) => (s.title || '').trim().toLowerCase() === refTitle);
      if (byTitle) return byTitle;
    }
    const refDisplay = cleanTrackDisplayTitle(refSub.displayTitle).toLowerCase();
    if (refDisplay) {
      const byDisplay = subtitles.find(
        (s) => cleanTrackDisplayTitle(s.displayTitle).toLowerCase() === refDisplay,
      );
      if (byDisplay) return byDisplay;
    }
    const refLang = (refSub.language || '').trim().toLowerCase();
    if (refLang && refLang !== 'unknown') {
      const byLang =
        subtitles.find(
          (s) =>
            (s.language || '').trim().toLowerCase() === refLang &&
            Boolean(s.isForced) === Boolean(refSub.isForced),
        ) || subtitles.find((s) => (s.language || '').trim().toLowerCase() === refLang);
      if (byLang) return byLang;
    }
    return undefined;
  }
  const lower = selector.toLowerCase();
  return (
    subtitles.find((s) => (s.language || '').trim().toLowerCase() === lower && !s.isForced) ||
    subtitles.find((s) => (s.language || '').trim().toLowerCase() === lower)
  );
}

export interface BitrateSliderConfig {
  minMbps: number;
  maxMbps: number;
  stepMbps: number;
  defaultMbps: number;
  sourceMaxMbps: number | null;
}

export function formatMbps(mbps: number): string {
  const rounded = Math.round(mbps * 100) / 100;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)} Mbps`;
}

/**
 * Computes a Mbps slider range relative to the maximum source video bitrate in a queue
 * (or single video). Falls back to 1–20 Mbps if Jellyfin did not report source bitrates.
 */
export function computeBitrateSliderConfig(
  bitratesBps: Array<number | undefined | null>,
): BitrateSliderConfig {
  let maxSourceBps = 0;
  for (const bps of bitratesBps) {
    if (typeof bps === 'number' && Number.isFinite(bps) && bps > maxSourceBps) {
      maxSourceBps = bps;
    }
  }

  if (maxSourceBps <= 0) {
    return {
      minMbps: 1,
      maxMbps: 20,
      stepMbps: 0.5,
      defaultMbps: 8,
      sourceMaxMbps: null,
    };
  }

  const sourceMaxMbps = maxSourceBps / 1_000_000;
  if (sourceMaxMbps <= 2) {
    const maxMbps = Math.max(0.5, Math.ceil(sourceMaxMbps * 4) / 4);
    return {
      minMbps: 0.25,
      maxMbps,
      stepMbps: 0.25,
      defaultMbps: maxMbps,
      sourceMaxMbps,
    };
  }
  if (sourceMaxMbps <= 25) {
    const maxMbps = Math.ceil(sourceMaxMbps * 2) / 2;
    return {
      minMbps: 1,
      maxMbps,
      stepMbps: 0.5,
      defaultMbps: maxMbps,
      sourceMaxMbps,
    };
  }

  const maxMbps = Math.min(200, Math.ceil(sourceMaxMbps));
  return {
    minMbps: 1,
    maxMbps,
    stepMbps: 1,
    defaultMbps: maxMbps,
    sourceMaxMbps,
  };
}

export type ResolutionPresetId = '4k' | '1080p' | '720p';

export interface ResolutionPreset {
  id: ResolutionPresetId;
  label: string;
  maxWidth: number;
  maxHeight: number;
}

export const RESOLUTION_PRESETS: Record<ResolutionPresetId, ResolutionPreset> = {
  '4k': { id: '4k', label: '4K', maxWidth: 3840, maxHeight: 2160 },
  '1080p': { id: '1080p', label: '1080p', maxWidth: 1920, maxHeight: 1080 },
  '720p': { id: '720p', label: '720p', maxWidth: 1280, maxHeight: 720 },
};

export interface ResolutionPresetsConfig {
  /** Empty when all items with known resolution fall below 720p (omit selector from confirm UI). */
  presets: ResolutionPreset[];
  defaultPreset: ResolutionPresetId | null;
  sourceLabel: string | null;
}

function classifyResolutionTier(width?: number | null, height?: number | null): number {
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 0;
  const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 0;
  if (w === 0 && h === 0) return -1; // unknown
  const longSide = Math.max(w, h);
  const shortSide = w > 0 && h > 0 ? Math.min(w, h) : 0;
  // Use long/short sides so widescreen (e.g. 3840x1600, 1920x800, 1280x536) and 4:3 (1440x1080, 960x720)
  // classify accurately as 4K / 1080p / 720p rather than getting downgraded by letterbox crops.
  if (longSide > 2048 || shortSide > 1152) return 3; // 4K / >1080p
  if (longSide >= 1800 || shortSide >= 1000) return 2; // 1080p
  if (longSide >= 1200 || shortSide >= 700) return 1; // 720p
  return 0; // below 720p
}

/**
 * Computes available resolution presets (4K, 1080p, 720p) for a single item or queue.
 * - If all known sources fall below 720p, returns an empty `presets` list so the confirm UI omits the option.
 * - Otherwise returns presets at or below the highest source tier (or all 3 if source resolution is unknown).
 */
export function computeResolutionPresetsConfig(
  sources: Array<{ width?: number | null; height?: number | null }>,
): ResolutionPresetsConfig {
  let highestTier = -1;
  let bestArea = 0;
  let bestDims: { width: number; height: number } | null = null;

  for (const src of sources) {
    const tier = classifyResolutionTier(src.width, src.height);
    if (tier > highestTier) {
      highestTier = tier;
    }
    const w = typeof src.width === 'number' && Number.isFinite(src.width) && src.width > 0 ? Math.round(src.width) : 0;
    const h = typeof src.height === 'number' && Number.isFinite(src.height) && src.height > 0 ? Math.round(src.height) : 0;
    if (w > 0 && h > 0 && w * h > bestArea) {
      bestArea = w * h;
      bestDims = { width: w, height: h };
    }
  }

  const sourceLabel = bestDims ? `${bestDims.width}×${bestDims.height}` : null;

  // Source is known and falls below 720p -> omit resolution selector entirely
  if (highestTier === 0) {
    return { presets: [], defaultPreset: null, sourceLabel };
  }

  // Unknown source dimensions -> expose all three presets, default 1080p
  if (highestTier === -1) {
    return {
      presets: [RESOLUTION_PRESETS['4k'], RESOLUTION_PRESETS['1080p'], RESOLUTION_PRESETS['720p']],
      defaultPreset: '1080p',
      sourceLabel: null,
    };
  }

  if (highestTier >= 3) {
    return {
      presets: [RESOLUTION_PRESETS['4k'], RESOLUTION_PRESETS['1080p'], RESOLUTION_PRESETS['720p']],
      defaultPreset: '4k',
      sourceLabel,
    };
  }

  if (highestTier === 2) {
    return {
      presets: [RESOLUTION_PRESETS['1080p'], RESOLUTION_PRESETS['720p']],
      defaultPreset: '1080p',
      sourceLabel,
    };
  }

  return {
    presets: [RESOLUTION_PRESETS['720p']],
    defaultPreset: '720p',
    sourceLabel,
  };
}

export type ResolutionBadge = '4K' | 'HD';

/**
 * Returns a quality badge for content:
 * - '4K' for 4K / UHD content (e.g. 3840x2160, 3840x1600, 4096x2160)
 * - 'HD' for 1080p content (e.g. 1920x1080, 1920x800, 1440x1080) — never shown if already 4K
 * - null for anything below 1080p (720p, 480p, etc.) or unknown dimensions
 */
export function getResolutionBadge(
  width?: number | null,
  height?: number | null,
): ResolutionBadge | null {
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 0;
  const h = typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : 0;
  if (w === 0 && h === 0) return null;
  const longSide = Math.max(w, h);
  const shortSide = w > 0 && h > 0 ? Math.min(w, h) : 0;
  if (longSide >= 3500 || shortSide >= 2000) return '4K';
  if (longSide >= 1800 || shortSide >= 1000) return 'HD';
  return null;
}
