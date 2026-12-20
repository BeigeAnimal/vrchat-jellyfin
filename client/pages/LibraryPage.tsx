import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { Input, Card, CardBody, Button } from '@heroui/react';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import SubtitleModal, { AudioTrack, SubtitleTrack } from '../components/SubtitleModal';
import PosterCard from '../components/PosterCard';
import GenreFilterBar, { GenreOption } from '../components/GenreFilterBar';
import { useQueue } from '../context/QueueContext';
import {
  clearPageSnapshot,
  getPageSnapshot,
  setPageSnapshot,
  useScrollMemory,
} from '../utils/pageCache';

interface LibraryItem {
  itemId: string;
  name: string | null;
  type: string;
  thumbnailUrl: string | null;
  hasSubtitles: boolean;
  hasEnglishDub?: boolean;
  isAnimeSubOnly?: boolean;
  subtitles: SubtitleTrack[];
  audioTracks?: AudioTrack[];
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
}

interface LibraryCacheData {
  items: LibraryItem[];
  offset: number;
  hasMore: boolean;
  searchQuery: string;
  libraryType: 'Movies' | 'TvShows' | null;
  groupCollections: boolean;
  genres: GenreOption[];
  selectedGenreIds: string[];
}

const PAGE_SIZE = 70;
const GROUP_COLLECTIONS_STORAGE_KEY = 'vrchat-jellyfin-group-collections-v1';

function loadGroupCollectionsPref(): boolean {
  try {
    const raw = localStorage.getItem(GROUP_COLLECTIONS_STORAGE_KEY);
    if (raw === 'false') return false;
    return true; // ON by default
  } catch {
    return true;
  }
}

function LibraryPage() {
  const { libraryId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const navState = (location.state || {}) as { libraryType?: string; libraryName?: string };

  const cacheKey = `library:${libraryId || ''}`;
  const initialGroupPref = loadGroupCollectionsPref();
  const initialSnap =
    navigationType === 'POP' ? getPageSnapshot<LibraryCacheData>(cacheKey)?.data : undefined;
  const canHydrateInitial = Boolean(
    initialSnap && initialSnap.groupCollections === initialGroupPref,
  );

  const [groupCollections, setGroupCollections] = useState<boolean>(initialGroupPref);
  const [items, setItems] = useState<LibraryItem[]>(() =>
    canHydrateInitial ? initialSnap!.items : [],
  );
  const [loading, setLoading] = useState<boolean>(() => !canHydrateInitial);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>(() =>
    canHydrateInitial ? initialSnap!.searchQuery : '',
  );
  const [isSearching, setIsSearching] = useState(false);
  const [hasMore, setHasMore] = useState<boolean>(() =>
    canHydrateInitial ? initialSnap!.hasMore : false,
  );
  const [offset, setOffset] = useState<number>(() =>
    canHydrateInitial ? initialSnap!.offset : 0,
  );
  const [libraryType, setLibraryType] = useState<'Movies' | 'TvShows' | null>(() =>
    canHydrateInitial ? initialSnap!.libraryType : null,
  );
  const [genres, setGenres] = useState<GenreOption[]>(() =>
    canHydrateInitial ? initialSnap!.genres || [] : [],
  );
  const [selectedGenreIds, setSelectedGenreIds] = useState<string[]>(() =>
    canHydrateInitial ? initialSnap!.selectedGenreIds || [] : [],
  );
  const [subtitleModalOpen, setSubtitleModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<LibraryItem | null>(null);
  const [queueingItemId, setQueueingItemId] = useState<string | null>(null);
  const { addItem, addItems } = useQueue();

  const loadingMoreRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const hydratedLibraryRef = useRef<string | null>(canHydrateInitial ? (libraryId || '') : null);
  const prevSearchRef = useRef<string>(searchQuery);
  const prevGroupRef = useRef<boolean>(groupCollections);
  const prevGenreKeyRef = useRef<string>(selectedGenreIds.join(','));

  useScrollMemory(cacheKey, !loading);

  const resolveLibraryType = (rows: LibraryItem[], hinted?: string) => {
    const hint = (hinted || '').toLowerCase();
    if (hint === 'tvshows') return 'TvShows';
    if (hint === 'movies') return 'Movies';
    if (rows.some((r) => r.type === 'Series')) return 'TvShows';
    return 'Movies';
  };

  const fetchPage = useCallback(
    async (
      query: string,
      pageOffset: number,
      append: boolean,
      groupIntoCollections: boolean,
      activeGenreIds: string[],
    ) => {
      if (!libraryId) return;
      const seq = ++fetchSeqRef.current;

      const params = new URLSearchParams();
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String(pageOffset));
      params.set('groupCollections', groupIntoCollections ? 'true' : 'false');
      if (query.trim()) {
        params.append('search', query.trim());
      }
      if (activeGenreIds.length > 0) {
        params.set('genreIds', activeGenreIds.join(','));
      }

      const response = await fetch(`/libraries/${libraryId}/items?${params}`);
      if (!response.ok) {
        throw new Error(`Failed to fetch items: ${response.status}`);
      }
      const data: LibraryItem[] = await response.json();
      if (seq !== fetchSeqRef.current) return;

      setItems((prev) => (append ? [...prev, ...data] : data));
      setHasMore(data.length >= PAGE_SIZE);
      setOffset(pageOffset + data.length);
      setLibraryType((prev) => prev || resolveLibraryType(data, navState.libraryType));
    },
    [libraryId, navState.libraryType],
  );

  // Keep in-memory snapshot in sync so Back navigation restores loaded pages immediately
  useEffect(() => {
    if (loading || !libraryId) return;
    setPageSnapshot<LibraryCacheData>(cacheKey, {
      items,
      offset,
      hasMore,
      searchQuery,
      libraryType,
      groupCollections,
      genres,
      selectedGenreIds,
    });
  }, [
    cacheKey,
    libraryId,
    loading,
    items,
    offset,
    hasMore,
    searchQuery,
    libraryType,
    groupCollections,
    genres,
    selectedGenreIds,
  ]);

  const debouncedSearch = useCallback(
    debounce(async (query: string, groupIntoCollections: boolean, activeGenreIds: string[]) => {
      setIsSearching(true);
      setError(null);
      try {
        await fetchPage(query, 0, false, groupIntoCollections, activeGenreIds);
      } catch (err) {
        console.error('Error searching items:', err);
        setError('Failed to search items');
      } finally {
        setIsSearching(false);
      }
    }, 250),
    [fetchPage],
  );

  useEffect(() => {
    if (!libraryId) return;
    if (hydratedLibraryRef.current === libraryId) {
      return;
    }

    const fetchInitialItems = async () => {
      setLoading(true);
      setError(null);
      try {
        const [genresRes] = await Promise.all([
          fetch(`/libraries/${libraryId}/genres`).catch(() => null),
          fetchPage('', 0, false, groupCollections, []),
        ]);
        if (genresRes && genresRes.ok) {
          const genresData: GenreOption[] = await genresRes.json();
          setGenres(genresData);
        }
        hydratedLibraryRef.current = libraryId;
      } catch (err) {
        console.error('Error fetching library items:', err);
        setError('Failed to load library items. Please try again later.');
      } finally {
        setLoading(false);
      }
    };

    fetchInitialItems();
  }, [libraryId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (searchQuery === prevSearchRef.current) return;
    prevSearchRef.current = searchQuery;
    if (!loading) {
      debouncedSearch(searchQuery, groupCollections, selectedGenreIds);
    }
  }, [searchQuery, groupCollections, selectedGenreIds, loading, debouncedSearch]);

  const genreKey = selectedGenreIds.join(',');

  useEffect(() => {
    if (groupCollections === prevGroupRef.current && genreKey === prevGenreKeyRef.current) return;
    prevGroupRef.current = groupCollections;
    prevGenreKeyRef.current = genreKey;
    clearPageSnapshot(cacheKey);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

    const reload = async () => {
      setIsSearching(true);
      setError(null);
      try {
        await fetchPage(searchQuery, 0, false, groupCollections, selectedGenreIds);
      } catch (err) {
        console.error('Error reloading library items:', err);
        setError('Failed to reload library items.');
      } finally {
        setIsSearching(false);
      }
    };
    void reload();
  }, [groupCollections, genreKey, selectedGenreIds, cacheKey, fetchPage, searchQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        const el = document.querySelector<HTMLInputElement>('input[aria-label="Search library"]');
        el?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleLoadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      await fetchPage(searchQuery, offset, true, groupCollections, selectedGenreIds);
    } catch (err) {
      console.error('Error loading more items:', err);
      setError('Failed to load more items');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [fetchPage, hasMore, offset, searchQuery, groupCollections, selectedGenreIds]);

  // Pre-fetch next page smoothly before the user hits the bottom of the grid
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loading || isSearching) return;
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void handleLoadMore();
        }
      },
      { rootMargin: '600px 0px' },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, isSearching, handleLoadMore]);

  const title =
    navState.libraryName ||
    (libraryType === 'Movies' ? 'Movies' : libraryType === 'TvShows' ? 'TV Shows' : 'Library');

  const handleToggleGroupCollections = () => {
    const next = !groupCollections;
    setGroupCollections(next);
    try {
      localStorage.setItem(GROUP_COLLECTIONS_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
  };

  const handleItemClick = useCallback(
    (item: LibraryItem) => {
      if (item.type === 'BoxSet') {
        navigate(`/collections/${item.itemId}`, {
          state: {
            collectionName: item.name || 'Collection',
            backPath: `/library/${libraryId}`,
            backLabel: title,
          },
        });
      } else if (libraryType === 'TvShows' || item.type === 'Series') {
        navigate(`/tvshow/${item.itemId}`, {
          state: { backPath: `/library/${libraryId}`, backLabel: title },
        });
      } else {
        setSelectedItem(item);
        setSubtitleModalOpen(true);
      }
    },
    [libraryType, libraryId, navigate, title],
  );

  const handleQueueBoxSet = useCallback(
    async (item: LibraryItem) => {
      const colName = item.name || 'Collection';
      setQueueingItemId(item.itemId);
      setError(null);
      try {
        const res = await fetch(`/api/collections/${item.itemId}/playable`);
        if (!res.ok) throw new Error(`Failed to fetch collection items: ${res.status}`);
        const playable: Array<{
          itemId: string;
          name: string;
          contextLabel?: string;
          thumbnailUrl: string | null;
          videoBitrate?: number;
          videoWidth?: number;
          videoHeight?: number;
          audioTracks?: AudioTrack[];
          subtitles?: SubtitleTrack[];
        }> = await res.json();
        if (playable.length === 0) {
          setError(`No playable videos found in "${colName}".`);
          return;
        }
        addItems(
          playable.map((entry) => ({
            itemId: entry.itemId,
            name: entry.name,
            contextLabel: entry.contextLabel ? `${colName} · ${entry.contextLabel}` : colName,
            thumbnailUrl: entry.thumbnailUrl,
            videoBitrate: entry.videoBitrate,
            videoWidth: entry.videoWidth,
            videoHeight: entry.videoHeight,
            audioTracks: entry.audioTracks || [],
            subtitles: entry.subtitles || [],
          })),
          `Queued ${playable.length} item(s) from ${colName}`,
        );
      } catch (err) {
        console.error('Error queueing collection:', err);
        setError(`Failed to queue "${colName}".`);
      } finally {
        setQueueingItemId(null);
      }
    },
    [addItems],
  );

  const handleQueueSeries = useCallback(
    async (item: LibraryItem) => {
      const showName = item.name || 'Show';
      setQueueingItemId(item.itemId);
      setError(null);
      try {
        const res = await fetch(`/tvshows/${item.itemId}/episodes`);
        if (!res.ok) throw new Error(`Failed to fetch show episodes: ${res.status}`);
        const episodes: Array<{
          itemId: string;
          name: string | null;
          index: number | null;
          seasonIndex?: number | null;
          seasonName?: string | null;
          thumbnailUrl: string | null;
          videoBitrate?: number;
          videoWidth?: number;
          videoHeight?: number;
          audioTracks?: AudioTrack[];
          subtitles?: SubtitleTrack[];
        }> = await res.json();
        if (episodes.length === 0) {
          setError(`No playable episodes found for "${showName}".`);
          return;
        }
        addItems(
          episodes.map((ep) => {
            const sPrefix = ep.seasonIndex != null ? `S${String(ep.seasonIndex).padStart(2, '0')}` : '';
            const ePrefix = ep.index != null ? `E${String(ep.index).padStart(2, '0')}` : '';
            const code = `${sPrefix}${ePrefix}`;
            const epLabel = code
              ? `${code}: ${ep.name || 'Unnamed Episode'}`
              : ep.seasonName
                ? `${ep.seasonName} - ${ep.name || 'Unnamed Episode'}`
                : ep.name || 'Unnamed Episode';
            return {
              itemId: ep.itemId,
              name: epLabel,
              contextLabel: ep.seasonName ? `${showName} · ${ep.seasonName}` : showName,
              thumbnailUrl: ep.thumbnailUrl,
              videoBitrate: ep.videoBitrate,
              videoWidth: ep.videoWidth,
              videoHeight: ep.videoHeight,
              audioTracks: ep.audioTracks || [],
              subtitles: ep.subtitles || [],
            };
          }),
          `Queued all ${episodes.length} episode(s) of ${showName}`,
        );
      } catch (err) {
        console.error('Error queueing show:', err);
        setError(`Failed to queue "${showName}".`);
      } finally {
        setQueueingItemId(null);
      }
    },
    [addItems],
  );

  const handleQueueSingle = useCallback(
    (item: LibraryItem) => {
      addItem({
        itemId: item.itemId,
        name: item.name || 'Unnamed',
        contextLabel: title,
        thumbnailUrl: item.thumbnailUrl,
        videoBitrate: item.videoBitrate,
        videoWidth: item.videoWidth,
        videoHeight: item.videoHeight,
        audioTracks: item.audioTracks,
        subtitles: item.subtitles,
      });
    },
    [addItem, title],
  );

  const handleToggleGenre = useCallback((genreId: string) => {
    setSelectedGenreIds((prev) =>
      prev.includes(genreId) ? prev.filter((id) => id !== genreId) : [...prev, genreId],
    );
  }, []);

  const handleClearGenres = useCallback(() => {
    setSelectedGenreIds([]);
  }, []);

  const clearSearch = () => {
    setSearchQuery('');
  };

  const clearAllFilters = () => {
    setSearchQuery('');
    setSelectedGenreIds([]);
  };

  const getSearchStatusText = () => {
    if (isSearching) return 'Updating...';
    if (searchQuery.trim() || selectedGenreIds.length > 0) {
      const activeNames = selectedGenreIds
        .map((id) => genres.find((g) => g.id === id)?.name)
        .filter(Boolean);
      const genreSuffix = activeNames.length > 0 ? ` in ${activeNames.join(', ')}` : '';
      return `Showing ${items.length} ${items.length === 1 ? 'result' : 'results'}${genreSuffix}`;
    }
    return 'Tip: press / to focus search';
  };

  if (loading) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">{title}</h1>
        <div className="poster-grid">
          {Array.from({ length: 21 }, (_, i) => (
            <Card key={i} className="bg-gray-800 animate-pulse">
              <CardBody className="p-0">
                <div className="aspect-[2/3] bg-gray-700" />
              </CardBody>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (error && items.length === 0) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">{title}</h1>
        <div className="text-red-400 text-center" role="alert">
          <p>{error}</p>
          <Button className="mt-4" color="primary" onPress={() => window.location.reload()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
      <div className="mb-6 sm:mb-8">
        <Button variant="ghost" className="mb-4" onPress={() => navigate('/')}>
          ← Libraries
        </Button>
        <h1 className="text-2xl sm:text-3xl font-bold mb-4">{title}</h1>

        <div className="flex flex-wrap items-start sm:items-center gap-3 sm:gap-4 mb-2">
          <div className="w-full sm:w-96 max-w-md">
            <Input
              type="search"
              aria-label="Search library"
              placeholder={`Search ${libraryType === 'Movies' ? 'movies' : 'TV shows'}...`}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') clearSearch();
              }}
              startContent={<MagnifyingGlassIcon className="w-4 h-4" />}
              endContent={
                searchQuery ? (
                  <Button
                    isIconOnly
                    variant="light"
                    size="sm"
                    aria-label="Clear search"
                    onPress={clearSearch}
                    className="text-gray-400 hover:text-white"
                  >
                    <XMarkIcon className="w-4 h-4" />
                  </Button>
                ) : null
              }
            />
          </div>

          <GenreFilterBar
            genres={genres}
            selectedIds={selectedGenreIds}
            disabled={isSearching}
            onToggle={handleToggleGenre}
            onClear={handleClearGenres}
          />

          <label className="inline-flex items-center gap-2.5 text-sm text-gray-200 select-none cursor-pointer bg-gray-800/90 border border-gray-700 hover:border-gray-600 px-3 py-2 rounded-lg transition-colors">
            <button
              type="button"
              role="switch"
              aria-checked={groupCollections}
              disabled={isSearching}
              onClick={handleToggleGroupCollections}
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                groupCollections ? 'bg-blue-600' : 'bg-gray-600'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                  groupCollections ? 'translate-x-[18px]' : 'translate-x-[4px]'
                }`}
              />
            </button>
            <span className="text-xs sm:text-sm font-medium whitespace-nowrap">
              Group into collections
            </span>
          </label>
        </div>

        <div className="flex items-center gap-3 mt-1">
          <p className="text-sm text-gray-400">{getSearchStatusText()}</p>
          {(searchQuery.trim() || selectedGenreIds.length > 0) && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="text-xs text-blue-400 hover:text-blue-300 underline cursor-pointer"
            >
              Clear filters
            </button>
          )}
        </div>
        {error && (
          <p className="text-sm text-red-400 mt-1" role="alert">{error}</p>
        )}
      </div>

      <div className="poster-grid">
        {items.map((item) => {
          const isBoxSet = item.type === 'BoxSet';
          const isSeries = !isBoxSet && (item.type === 'Series' || libraryType === 'TvShows');
          const isContainer = isBoxSet || isSeries;
          return (
            <PosterCard
              key={item.itemId}
              item={item}
              title={item.name || 'Unnamed'}
              thumbnailUrl={item.thumbnailUrl}
              hasSubtitles={item.hasSubtitles && !isContainer}
              hasEnglishDub={Boolean(item.hasEnglishDub)}
              isAnimeSubOnly={Boolean(item.isAnimeSubOnly)}
              videoWidth={!isContainer ? item.videoWidth : undefined}
              videoHeight={!isContainer ? item.videoHeight : undefined}
              onOpen={handleItemClick}
              actionLabel={
                isContainer && queueingItemId === item.itemId ? 'Queueing...' : '+ Queue'
              }
              actionDisabled={isContainer ? queueingItemId !== null : false}
              onAction={
                isBoxSet ? handleQueueBoxSet : isSeries ? handleQueueSeries : handleQueueSingle
              }
            />
          );
        })}
      </div>

      {items.length === 0 && !isSearching && (
        <div className="text-center py-12">
          <p className="text-gray-400 mb-4">
            {searchQuery || selectedGenreIds.length > 0
              ? 'No items match your active search or genre filter.'
              : 'This library is empty.'}
          </p>
          {(searchQuery || selectedGenreIds.length > 0) && (
            <Button onPress={clearAllFilters} variant="ghost">
              Clear filters
            </Button>
          )}
        </div>
      )}

      {hasMore && items.length > 0 && (
        <div ref={sentinelRef} className="flex justify-center mt-8 py-2">
          <Button color="primary" variant="flat" isLoading={loadingMore} onPress={handleLoadMore}>
            {loadingMore ? 'Loading more...' : 'Load more'}
          </Button>
        </div>
      )}

      {selectedItem && (
        <SubtitleModal
          isOpen={subtitleModalOpen}
          onClose={() => setSubtitleModalOpen(false)}
          itemId={selectedItem.itemId}
          itemName={selectedItem.name || 'Unknown'}
          videoBitrate={selectedItem.videoBitrate}
          videoWidth={selectedItem.videoWidth}
          videoHeight={selectedItem.videoHeight}
          subtitles={selectedItem.subtitles}
          audioTracks={selectedItem.audioTracks}
        />
      )}
    </div>
  );
}

function debounce<T extends (...args: any[]) => any>(
  func: T,
  wait: number,
): (...args: Parameters<T>) => void {
  let timeout: ReturnType<typeof setTimeout>;
  return (...args: Parameters<T>) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

export default LibraryPage;
