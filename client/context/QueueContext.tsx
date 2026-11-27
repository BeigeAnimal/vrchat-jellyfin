// client/context/QueueContext.tsx

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import {
  AudioTrack,
  SubtitleTrack,
  findMatchingAudioTrack,
  findMatchingSubtitleTrack,
  pickPreferredAudioTrack,
} from '../utils/tracks';

export interface QueuedDraftItem {
  uid: string;
  itemId: string;
  name: string;
  contextLabel?: string;
  thumbnailUrl?: string | null;
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
  audioTracks: AudioTrack[];
  subtitles: SubtitleTrack[];
  selectedAudio: string;
  selectedSubtitle: string;
}

export interface AddQueueInput {
  itemId: string;
  name: string;
  contextLabel?: string;
  thumbnailUrl?: string | null;
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
  audioTracks?: AudioTrack[];
  subtitles?: SubtitleTrack[];
  selectedAudio?: string;
  selectedSubtitle?: string;
}

interface QueueContextValue {
  items: QueuedDraftItem[];
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  preferredAudioLang: string;
  setPreferredAudioLang: (lang: string) => void;
  toastMessage: string | null;
  addItem: (item: AddQueueInput) => void;
  addItems: (newItems: AddQueueInput[], summaryLabel?: string) => void;
  removeItem: (uid: string) => void;
  moveItem: (index: number, direction: -1 | 1) => void;
  updateItemTracks: (uid: string, selectedAudio: string, selectedSubtitle: string) => void;
  applyAudioLanguageToAll: (selector: string) => void;
  applySubtitleLanguageToAll: (selector: string) => void;
  applyItemTracksToAll: (uid: string) => void;
  shuffleQueue: () => void;
  clearQueue: () => void;
}

const STORAGE_KEY = 'vrchat-jellyfin-queue-v1';
const PREFERRED_AUDIO_STORAGE_KEY = 'vrchat-jellyfin-preferred-audio-lang-v1';

function makeUid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function toDraftItem(input: AddQueueInput, preferredAudioLang: string): QueuedDraftItem {
  const audioTracks = input.audioTracks || [];
  const subtitles = input.subtitles || [];
  const preferredAudio = pickPreferredAudioTrack(audioTracks, preferredAudioLang);
  return {
    uid: makeUid(),
    itemId: input.itemId,
    name: input.name,
    contextLabel: input.contextLabel,
    thumbnailUrl: input.thumbnailUrl ?? null,
    videoBitrate: input.videoBitrate,
    videoWidth: input.videoWidth,
    videoHeight: input.videoHeight,
    audioTracks,
    subtitles,
    selectedAudio:
      input.selectedAudio !== undefined
        ? input.selectedAudio
        : preferredAudio
          ? String(preferredAudio.index)
          : '',
    selectedSubtitle: input.selectedSubtitle ?? '',
  };
}

function loadSavedQueue(): QueuedDraftItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadPreferredAudioLang(): string {
  try {
    return localStorage.getItem(PREFERRED_AUDIO_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

const QueueContext = createContext<QueueContextValue | null>(null);

export function QueueProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<QueuedDraftItem[]>(() => loadSavedQueue());
  const [isOpen, setIsOpen] = useState(false);
  const [preferredAudioLang, setPreferredAudioLangState] = useState<string>(() =>
    loadPreferredAudioLang(),
  );
  const preferredAudioLangRef = useRef<string>(preferredAudioLang);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setPreferredAudioLang = useCallback((lang: string) => {
    const normalized = lang.trim().toLowerCase();
    preferredAudioLangRef.current = normalized;
    setPreferredAudioLangState(normalized);
    try {
      if (normalized) {
        localStorage.setItem(PREFERRED_AUDIO_STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(PREFERRED_AUDIO_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMessage(null), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore storage quota errors
    }
  }, [items]);

  const addItem = useCallback(
    (input: AddQueueInput) => {
      const pref = preferredAudioLangRef.current;
      setItems((prev) => [...prev, toDraftItem(input, pref)]);
      showToast(`Added "${input.name}" to queue`);
    },
    [showToast],
  );

  const addItems = useCallback(
    (newItems: AddQueueInput[], summaryLabel?: string) => {
      if (newItems.length === 0) return;
      const pref = preferredAudioLangRef.current;
      setItems((prev) => [...prev, ...newItems.map((it) => toDraftItem(it, pref))]);
      showToast(summaryLabel || `Added ${newItems.length} item(s) to queue`);
    },
    [showToast],
  );

  const removeItem = useCallback((uid: string) => {
    setItems((prev) => prev.filter((item) => item.uid !== uid));
  }, []);

  const moveItem = useCallback((index: number, direction: -1 | 1) => {
    setItems((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  }, []);

  const updateItemTracks = useCallback((uid: string, selectedAudio: string, selectedSubtitle: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.uid === uid ? { ...item, selectedAudio, selectedSubtitle } : item,
      ),
    );
  }, []);

  const applyAudioLanguageToAll = useCallback(
    (selector: string) => {
      setItems((prev) => {
        let refTrack: AudioTrack | undefined;
        if (selector.startsWith('__key__:')) {
          const targetKey = selector.slice('__key__:'.length);
          for (const it of prev) {
            const found = findMatchingAudioTrack(it.audioTracks, `__key__:${targetKey}`);
            if (found) {
              refTrack = found;
              break;
            }
          }
        }
        return prev.map((item) => {
          if (selector === '__default__') {
            const def = item.audioTracks.find((t) => t.isDefault);
            return { ...item, selectedAudio: def ? String(def.index) : '' };
          }
          const match = findMatchingAudioTrack(item.audioTracks, selector, refTrack);
          return match ? { ...item, selectedAudio: String(match.index) } : item;
        });
      });
    },
    [],
  );

  const applySubtitleLanguageToAll = useCallback(
    (selector: string) => {
      setItems((prev) => {
        let refSub: SubtitleTrack | undefined;
        if (selector.startsWith('__key__:')) {
          const targetKey = selector.slice('__key__:'.length);
          for (const it of prev) {
            const found = findMatchingSubtitleTrack(it.subtitles, `__key__:${targetKey}`);
            if (found) {
              refSub = found;
              break;
            }
          }
        }
        return prev.map((item) => {
          if (selector === '__none__') {
            return { ...item, selectedSubtitle: '' };
          }
          const match = findMatchingSubtitleTrack(item.subtitles, selector, refSub);
          return match ? { ...item, selectedSubtitle: String(match.index) } : { ...item, selectedSubtitle: '' };
        });
      });
    },
    [],
  );

  const applyItemTracksToAll = useCallback(
    (sourceUid: string) => {
      let updatedCount = 0;
      let totalCount = 0;
      setItems((prev) => {
        totalCount = prev.length;
        const source = prev.find((it) => it.uid === sourceUid);
        if (!source) return prev;

        const sourceAudio =
          source.selectedAudio === ''
            ? undefined
            : source.audioTracks.find((t) => String(t.index) === source.selectedAudio);
        const sourceAudioPos = sourceAudio ? source.audioTracks.indexOf(sourceAudio) : -1;

        const sourceSub =
          source.selectedSubtitle === ''
            ? undefined
            : source.subtitles.find((s) => String(s.index) === source.selectedSubtitle);
        const sourceSubPos = sourceSub ? source.subtitles.indexOf(sourceSub) : -1;

        return prev.map((item) => {
          if (item.uid === sourceUid) {
            updatedCount++;
            return item;
          }

          let nextAudio = item.selectedAudio;
          if (source.selectedAudio === '') {
            const def = item.audioTracks.find((t) => t.isDefault);
            nextAudio = def ? String(def.index) : '';
          } else if (sourceAudio) {
            const matchedAudio =
              findMatchingAudioTrack(item.audioTracks, '', sourceAudio) ||
              (sourceAudioPos >= 0 ? item.audioTracks[sourceAudioPos] : undefined);
            if (matchedAudio) {
              nextAudio = String(matchedAudio.index);
            }
          }

          let nextSub = item.selectedSubtitle;
          if (source.selectedSubtitle === '') {
            nextSub = '';
          } else if (sourceSub) {
            const matchedSub =
              findMatchingSubtitleTrack(item.subtitles, '', sourceSub) ||
              (sourceSubPos >= 0 ? item.subtitles[sourceSubPos] : undefined);
            nextSub = matchedSub ? String(matchedSub.index) : '';
          }

          updatedCount++;
          return { ...item, selectedAudio: nextAudio, selectedSubtitle: nextSub };
        });
      });
      if (totalCount > 0) {
        showToast(`Applied audio & subtitle tracks across ${updatedCount}/${totalCount} items`);
      }
    },
    [showToast],
  );

  const shuffleQueue = useCallback(() => {
    setItems((prev) => {
      if (prev.length < 2) return prev;
      const copy = [...prev];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      if (copy.every((item, idx) => item.uid === prev[idx].uid)) {
        [copy[0], copy[1]] = [copy[1], copy[0]];
      }
      return copy;
    });
    showToast('Shuffled queue');
  }, [showToast]);

  const clearQueue = useCallback(() => {
    setItems([]);
  }, []);

  return (
    <QueueContext.Provider
      value={{
        items,
        isOpen,
        setIsOpen,
        preferredAudioLang,
        setPreferredAudioLang,
        toastMessage,
        addItem,
        addItems,
        removeItem,
        moveItem,
        updateItemTracks,
        applyAudioLanguageToAll,
        applySubtitleLanguageToAll,
        applyItemTracksToAll,
        shuffleQueue,
        clearQueue,
      }}
    >
      {children}
    </QueueContext.Provider>
  );
}

export function useQueue(): QueueContextValue {
  const ctx = useContext(QueueContext);
  if (!ctx) {
    throw new Error('useQueue must be used within a QueueProvider');
  }
  return ctx;
}
