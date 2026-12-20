import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useNavigate, useNavigationType } from 'react-router-dom';
import { Input, Card, CardBody, Button } from '@heroui/react';
import { MagnifyingGlassIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { useQueue } from '../context/QueueContext';
import { AudioTrack, SubtitleTrack } from '../utils/tracks';
import PosterCard from '../components/PosterCard';
import GenreFilterBar, { GenreOption } from '../components/GenreFilterBar';
import {
  clearPageSnapshot,
  getPageSnapshot,
  setPageSnapshot,
  useScrollMemory,
} from '../utils/pageCache';

interface CollectionSummary {
  itemId: string;
  name: string | null;
  type: string;
  childCount?: number;
  thumbnailUrl: string | null;
}

interface PlayableCollectionItem {
  itemId: string;
  name: string;
  contextLabel?: string;
  thumbnailUrl: string | null;
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
  audioTracks?: AudioTrack[];
  subtitles?: SubtitleTrack[];
}

interface CollectionsCacheData {
  collections: CollectionSummary[];
  offset: number;
  hasMore: boolean;
  searchQuery: string;
  genres: GenreOption[];
  selectedGenreIds: string[];
}

const PAGE_SIZE = 70;
const CACHE_KEY = 'collections';

function CollectionsPage() {
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const { addItems } = useQueue();

  const initialSnap =
    navigationType === 'POP' ? getPageSnapshot<CollectionsCacheData>(CACHE_KEY)?.data : undefined;

  const [collections, setCollections] = useState<CollectionSummary[]>(() =>
    initialSnap ? initialSnap.collections : [],
  );
  const [loading, setLoading] = useState<boolean>(() => !initialSnap);
  const [loadingMore, setLoadingMore] = useState(false);
  const [queueingId, setQueueingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>(() =>
    initialSnap ? initialSnap.searchQuery : '',
  );
  const [isSearching, setIsSearching] = useState(false);
  const [hasMore, setHasMore] = useState<boolean>(() => (initialSnap ? initialSnap.hasMore : false));
  const [offset, setOffset] = useState<number>(() => (initialSnap ? initialSnap.offset : 0));
  const [genres, setGenres] = useState<GenreOption[]>(() =>
    initialSnap ? initialSnap.genres || [] : [],
  );
  const [selectedGenreIds, setSelectedGenreIds] = useState<string[]>(() =>
    initialSnap ? initialSnap.selectedGenreIds || [] : [],
  );

  const loadingMoreRef = useRef(false);
  const fetchSeqRef = useRef(0);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const hydratedRef = useRef<boolean>(Boolean(initialSnap));
  const prevSearchRef = useRef<string>(searchQuery);
  const prevGenreKeyRef = useRef<string>(selectedGenreIds.join(','));

  useScrollMemory(CACHE_KEY, !loading);

  const fetchPage = useCallback(
    async (query: string, pageOffset: number, append: boolean, activeGenreIds: string[]) => {
      const seq = ++fetchSeqRef.current;
      const params = new URLSearchParams();
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String(pageOffset));
      if (query.trim()) {
        params.append('search', query.trim());
      }
      if (activeGenreIds.length > 0) {
        params.set('genreIds', activeGenreIds.join(','));
      }

      const response = await fetch(`/api/collections?${params}`);
      if (!response.ok) {
        throw new Error(`Failed to fetch collections: ${response.status}`);
      }
      const data: CollectionSummary[] = await response.json();
      if (seq !== fetchSeqRef.current) return;

      setCollections((prev) => (append ? [...prev, ...data] : data));
      setHasMore(data.length >= PAGE_SIZE);
      setOffset(pageOffset + data.length);
    },
    [],
  );

  useEffect(() => {
    if (loading) return;
    setPageSnapshot<CollectionsCacheData>(CACHE_KEY, {
      collections,
      offset,
      hasMore,
      searchQuery,
      genres,
      selectedGenreIds,
    });
  }, [loading, collections, offset, hasMore, searchQuery, genres, selectedGenreIds]);

  const debouncedSearch = useCallback(
    debounce(async (query: string, activeGenreIds: string[]) => {
      setIsSearching(true);
      setError(null);
      try {
        await fetchPage(query, 0, false, activeGenreIds);
      } catch (err) {
        console.error('Error searching collections:', err);
        setError('Failed to search collections');
      } finally {
        setIsSearching(false);
      }
    }, 250),
    [fetchPage],
  );

  useEffect(() => {
    if (hydratedRef.current) return;
    const loadInitial = async () => {
      setLoading(true);
      setError(null);
      try {
        const [genresRes] = await Promise.all([
          fetch('/api/collections/genres').catch(() => null),
          fetchPage('', 0, false, []),
        ]);
        if (genresRes && genresRes.ok) {
          const genresData: GenreOption[] = await genresRes.json();
          setGenres(genresData);
        }
        hydratedRef.current = true;
      } catch (err) {
        console.error('Error fetching collections:', err);
        setError('Failed to load collections. Please try again later.');
      } finally {
        setLoading(false);
      }
    };

    loadInitial();
  }, [fetchPage]);

  useEffect(() => {
    if (searchQuery === prevSearchRef.current) return;
    prevSearchRef.current = searchQuery;
    if (!loading) {
      debouncedSearch(searchQuery, selectedGenreIds);
    }
  }, [searchQuery, selectedGenreIds, loading, debouncedSearch]);

  const genreKey = selectedGenreIds.join(',');

  useEffect(() => {
    if (genreKey === prevGenreKeyRef.current) return;
    prevGenreKeyRef.current = genreKey;
    clearPageSnapshot(CACHE_KEY);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

    const reload = async () => {
      setIsSearching(true);
      setError(null);
      try {
        await fetchPage(searchQuery, 0, false, selectedGenreIds);
      } catch (err) {
        console.error('Error filtering collections:', err);
        setError('Failed to filter collections');
      } finally {
        setIsSearching(false);
      }
    };
    void reload();
  }, [genreKey, selectedGenreIds, fetchPage, searchQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        const el = document.querySelector<HTMLInputElement>('input[aria-label="Search collections"]');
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
      await fetchPage(searchQuery, offset, true, selectedGenreIds);
    } catch (err) {
      console.error('Error loading more collections:', err);
      setError('Failed to load more collections');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [fetchPage, hasMore, offset, searchQuery, selectedGenreIds]);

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

  const handleOpenCollection = useCallback(
    (collection: CollectionSummary) => {
      navigate(`/collections/${collection.itemId}`, {
        state: {
          collectionName: collection.name || 'Unnamed Collection',
          backPath: '/collections',
          backLabel: 'Collections',
        },
      });
    },
    [navigate],
  );

  const handleQueueCollection = useCallback(
    async (collection: CollectionSummary) => {
      const colName = collection.name || 'Collection';
      setQueueingId(collection.itemId);
      setError(null);
      try {
        const res = await fetch(`/api/collections/${collection.itemId}/playable`);
        if (!res.ok) throw new Error(`Failed to fetch collection items: ${res.status}`);
        const items: PlayableCollectionItem[] = await res.json();
        if (items.length === 0) {
          setError(`No playable videos found in "${colName}".`);
          return;
        }
        addItems(
          items.map((item) => ({
            itemId: item.itemId,
            name: item.name,
            contextLabel: item.contextLabel ? `${colName} · ${item.contextLabel}` : colName,
            thumbnailUrl: item.thumbnailUrl,
            videoBitrate: item.videoBitrate,
            videoWidth: item.videoWidth,
            videoHeight: item.videoHeight,
            audioTracks: item.audioTracks || [],
            subtitles: item.subtitles || [],
          })),
          `Queued ${items.length} item(s) from ${colName}`,
        );
      } catch (err) {
        console.error('Error queueing collection:', err);
        setError(`Failed to queue "${colName}".`);
      } finally {
        setQueueingId(null);
      }
    },
    [addItems],
  );

  const handleToggleGenre = useCallback((genreId: string) => {
    setSelectedGenreIds((prev) =>
      prev.includes(genreId) ? prev.filter((id) => id !== genreId) : [...prev, genreId],
    );
  }, []);

  const handleClearGenres = useCallback(() => {
    setSelectedGenreIds([]);
  }, []);

  const clearSearch = () => setSearchQuery('');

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
      return `Showing ${collections.length} ${collections.length === 1 ? 'collection' : 'collections'}${genreSuffix}`;
    }
    return 'Tip: press / to focus search';
  };

  if (loading) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">Collections</h1>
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

  if (error && collections.length === 0) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">Collections</h1>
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
        <h1 className="text-2xl sm:text-3xl font-bold mb-4">Collections</h1>

        <div className="flex flex-wrap items-start sm:items-center gap-3 sm:gap-4 mb-2">
          <div className="w-full sm:w-96 max-w-md">
            <Input
              type="search"
              aria-label="Search collections"
              placeholder="Search collections..."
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
        {collections.map((collection) => (
          <PosterCard
            key={collection.itemId}
            item={collection}
            title={collection.name || 'Unnamed Collection'}
            thumbnailUrl={collection.thumbnailUrl}
            emptyPosterLabel="No Poster"
            topRightPill={collection.childCount != null && collection.childCount > 0 ? collection.childCount : undefined}
            onOpen={handleOpenCollection}
            actionLabel={queueingId === collection.itemId ? 'Queueing...' : '+ Queue'}
            actionDisabled={queueingId !== null}
            onAction={handleQueueCollection}
          />
        ))}
      </div>

      {collections.length === 0 && !isSearching && (
        <div className="text-center py-12">
          <p className="text-gray-400 mb-4">
            {searchQuery || selectedGenreIds.length > 0
              ? 'No collections match your active search or genre filter.'
              : 'No collections found on this Jellyfin server.'}
          </p>
          {(searchQuery || selectedGenreIds.length > 0) && (
            <Button onPress={clearAllFilters} variant="ghost">
              Clear filters
            </Button>
          )}
        </div>
      )}

      {hasMore && collections.length > 0 && (
        <div ref={sentinelRef} className="flex justify-center mt-8 py-2">
          <Button color="primary" variant="flat" isLoading={loadingMore} onPress={handleLoadMore}>
            {loadingMore ? 'Loading more...' : 'Load more'}
          </Button>
        </div>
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

export default CollectionsPage;
