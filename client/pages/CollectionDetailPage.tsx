import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { Card, CardBody, Button } from '@heroui/react';
import SubtitleModal, { AudioTrack, SubtitleTrack } from '../components/SubtitleModal';
import PosterCard from '../components/PosterCard';
import { useQueue } from '../context/QueueContext';
import { getPageSnapshot, setPageSnapshot, useScrollMemory } from '../utils/pageCache';

interface CollectionItem {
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

function isContainerType(type: string | undefined): boolean {
  return type === 'Series' || type === 'Season' || type === 'BoxSet';
}

function CollectionDetailPage() {
  const { collectionId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const navState = (location.state || {}) as {
    collectionName?: string;
    backPath?: string;
    backLabel?: string;
  };
  const { addItem, addItems } = useQueue();

  const cacheKey = `collection:${collectionId || ''}`;
  const initialSnap =
    navigationType === 'POP'
      ? getPageSnapshot<{ collectionName: string; items: CollectionItem[] }>(cacheKey)?.data
      : undefined;

  const [collectionName, setCollectionName] = useState<string>(
    () => initialSnap?.collectionName || navState.collectionName || '',
  );
  const [items, setItems] = useState<CollectionItem[]>(() => initialSnap?.items || []);
  const [loading, setLoading] = useState<boolean>(() => !initialSnap);
  const [queueingAll, setQueueingAll] = useState(false);
  const [queueingItemId, setQueueingItemId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subtitleModalOpen, setSubtitleModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<CollectionItem | null>(null);
  const hydratedIdRef = useRef<string | null>(initialSnap ? (collectionId || '') : null);

  useScrollMemory(cacheKey, !loading);

  useEffect(() => {
    if (!collectionId) return;
    if (hydratedIdRef.current === collectionId) return;

    const fetchCollection = async () => {
      setLoading(true);
      setError(null);

      try {
        const [detailsRes, itemsRes] = await Promise.all([
          navState.collectionName ? Promise.resolve(null) : fetch(`/items/${collectionId}/details`),
          fetch(`/api/collections/${collectionId}/items`),
        ]);

        let resolvedName = navState.collectionName || 'Collection';
        if (detailsRes && detailsRes.ok) {
          const detailsData = await detailsRes.json();
          resolvedName = detailsData.name || 'Collection';
          setCollectionName(resolvedName);
        }

        if (!itemsRes.ok) {
          throw new Error(`Failed to fetch collection items: ${itemsRes.status}`);
        }
        const itemsData: CollectionItem[] = await itemsRes.json();
        setItems(itemsData);
        hydratedIdRef.current = collectionId;
        setPageSnapshot(cacheKey, { collectionName: resolvedName, items: itemsData });
      } catch (err) {
        console.error('Error fetching collection items:', err);
        setError('Failed to load collection items. Please try again later.');
      } finally {
        setLoading(false);
      }
    };

    fetchCollection();
  }, [collectionId, navState.collectionName, cacheKey]);

  const handleBack = () => {
    const idx = window.history.state?.idx;
    if (navState.backPath && typeof idx === 'number' && idx > 0) {
      navigate(-1);
    } else {
      navigate(navState.backPath || '/collections');
    }
  };

  const playableItems = items.filter((item) => !isContainerType(item.type));
  const hasExpandableSeries = items.some((item) => item.type === 'Series' || item.type === 'Season');
  const title = collectionName || 'Collection';

  const handleItemClick = useCallback(
    (item: CollectionItem) => {
      if (item.type === 'Series') {
        navigate(`/tvshow/${item.itemId}`, {
          state: { backPath: `/collections/${collectionId}`, backLabel: title },
        });
      } else if (item.type === 'Season') {
        navigate(`/season/${item.itemId}`, {
          state: { showName: title, backPath: `/collections/${collectionId}`, backLabel: title },
        });
      } else if (item.type === 'BoxSet') {
        navigate(`/collections/${item.itemId}`, {
          state: {
            collectionName: item.name || 'Collection',
            backPath: `/collections/${collectionId}`,
            backLabel: title,
          },
        });
      } else {
        setSelectedItem(item);
        setSubtitleModalOpen(true);
      }
    },
    [navigate, collectionId, title],
  );

  const handleQueueSingle = useCallback(
    (item: CollectionItem) => {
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

  const handleQueueContainer = useCallback(
    async (item: CollectionItem) => {
      const itemName = item.name || 'Item';
      setQueueingItemId(item.itemId);
      setError(null);
      try {
        if (item.type === 'Series') {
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
            setError(`No playable episodes found for "${itemName}".`);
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
                contextLabel: ep.seasonName ? `${itemName} · ${ep.seasonName}` : itemName,
                thumbnailUrl: ep.thumbnailUrl,
                videoBitrate: ep.videoBitrate,
                videoWidth: ep.videoWidth,
                videoHeight: ep.videoHeight,
                audioTracks: ep.audioTracks || [],
                subtitles: ep.subtitles || [],
              };
            }),
            `Queued all ${episodes.length} episode(s) of ${itemName}`,
          );
        } else if (item.type === 'Season') {
          const res = await fetch(`/seasons/${item.itemId}/episodes`);
          if (!res.ok) throw new Error(`Failed to fetch season episodes: ${res.status}`);
          const episodes: Array<{
            itemId: string;
            name: string | null;
            index: number | null;
            thumbnailUrl: string | null;
            videoBitrate?: number;
            videoWidth?: number;
            videoHeight?: number;
            audioTracks?: AudioTrack[];
            subtitles?: SubtitleTrack[];
          }> = await res.json();
          if (episodes.length === 0) {
            setError(`No playable episodes found for "${itemName}".`);
            return;
          }
          addItems(
            episodes.map((ep) => {
              const ePrefix = ep.index != null ? `E${String(ep.index).padStart(2, '0')}: ` : '';
              return {
                itemId: ep.itemId,
                name: `${ePrefix}${ep.name || 'Unnamed Episode'}`,
                contextLabel: `${title} · ${itemName}`,
                thumbnailUrl: ep.thumbnailUrl,
                videoBitrate: ep.videoBitrate,
                videoWidth: ep.videoWidth,
                videoHeight: ep.videoHeight,
                audioTracks: ep.audioTracks || [],
                subtitles: ep.subtitles || [],
              };
            }),
            `Queued ${episodes.length} episode(s) from ${itemName}`,
          );
        } else if (item.type === 'BoxSet') {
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
            setError(`No playable videos found in "${itemName}".`);
            return;
          }
          addItems(
            playable.map((entry) => ({
              itemId: entry.itemId,
              name: entry.name,
              contextLabel: entry.contextLabel ? `${itemName} · ${entry.contextLabel}` : itemName,
              thumbnailUrl: entry.thumbnailUrl,
              videoBitrate: entry.videoBitrate,
              videoWidth: entry.videoWidth,
              videoHeight: entry.videoHeight,
              audioTracks: entry.audioTracks || [],
              subtitles: entry.subtitles || [],
            })),
            `Queued ${playable.length} item(s) from ${itemName}`,
          );
        }
      } catch (err) {
        console.error('Error queueing item:', err);
        setError(`Failed to queue "${itemName}".`);
      } finally {
        setQueueingItemId(null);
      }
    },
    [addItems, title],
  );

  const handleQueueCollection = async () => {
    if (items.length === 0) return;

    if (!hasExpandableSeries) {
      if (playableItems.length === 0) return;
      addItems(
        playableItems.map((item) => ({
          itemId: item.itemId,
          name: item.name || 'Unnamed',
          contextLabel: title,
          thumbnailUrl: item.thumbnailUrl,
          videoBitrate: item.videoBitrate,
          videoWidth: item.videoWidth,
          videoHeight: item.videoHeight,
          audioTracks: item.audioTracks || [],
          subtitles: item.subtitles || [],
        })),
        `Queued ${playableItems.length} item(s) from ${title}`,
      );
      return;
    }

    if (!collectionId) return;
    setQueueingAll(true);
    try {
      const res = await fetch(`/api/collections/${collectionId}/playable`);
      if (!res.ok) throw new Error(`Failed to resolve collection items: ${res.status}`);
      const resolved: Array<{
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
      if (resolved.length === 0) return;
      addItems(
        resolved.map((item) => ({
          itemId: item.itemId,
          name: item.name,
          contextLabel: item.contextLabel ? `${title} · ${item.contextLabel}` : title,
          thumbnailUrl: item.thumbnailUrl,
          videoBitrate: item.videoBitrate,
          videoWidth: item.videoWidth,
          videoHeight: item.videoHeight,
          audioTracks: item.audioTracks || [],
          subtitles: item.subtitles || [],
        })),
        `Queued ${resolved.length} item(s) from ${title}`,
      );
    } catch (err) {
      console.error('Error queueing collection:', err);
      setError('Failed to queue collection items.');
    } finally {
      setQueueingAll(false);
    }
  };

  if (loading) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">{title}</h1>
        <div className="poster-grid">
          {Array.from({ length: 14 }, (_, i) => (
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
        <Button onPress={handleBack} variant="ghost" className="mb-4">
          ← {navState.backLabel || 'Collections'}
        </Button>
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
      <div className="mb-8">
        <Button onPress={handleBack} variant="ghost" className="mb-4">
          ← {navState.backLabel || 'Collections'}
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold mb-1">{title}</h1>
            <p className="text-gray-400">
              {items.length} {items.length === 1 ? 'item' : 'items'} in this collection
            </p>
          </div>
          {(playableItems.length > 0 || hasExpandableSeries) && (
            <Button
              color="primary"
              isLoading={queueingAll}
              isDisabled={queueingItemId !== null}
              onPress={handleQueueCollection}
            >
              {hasExpandableSeries
                ? '+ Queue Entire Collection'
                : `+ Queue Collection (${playableItems.length})`}
            </Button>
          )}
        </div>
        {error && (
          <p className="text-sm text-red-400 mt-2" role="alert">{error}</p>
        )}
      </div>

      <div className="poster-grid">
        {items.map((item) => {
          const isContainer = isContainerType(item.type);
          const name = item.name || 'Unnamed';
          return (
            <PosterCard
              key={item.itemId}
              item={item}
              title={name}
              thumbnailUrl={item.thumbnailUrl}
              emptyPosterLabel="No Poster"
              topLeftTag={item.type === 'Series' ? 'TV' : undefined}
              hasSubtitles={item.hasSubtitles && !isContainer}
              hasEnglishDub={Boolean(item.hasEnglishDub)}
              isAnimeSubOnly={Boolean(item.isAnimeSubOnly)}
              videoWidth={!isContainer ? item.videoWidth : undefined}
              videoHeight={!isContainer ? item.videoHeight : undefined}
              onOpen={handleItemClick}
              actionLabel={
                isContainer && queueingItemId === item.itemId ? 'Queueing...' : '+ Queue'
              }
              actionDisabled={isContainer ? queueingItemId !== null || queueingAll : false}
              onAction={isContainer ? handleQueueContainer : handleQueueSingle}
            />
          );
        })}
      </div>

      {items.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-400">This collection is empty.</p>
        </div>
      )}

      {selectedItem && (
        <SubtitleModal
          isOpen={subtitleModalOpen}
          onClose={() => setSubtitleModalOpen(false)}
          itemId={selectedItem.itemId}
          itemName={selectedItem.name || 'Unknown'}
          contextLabel={title}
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

export default CollectionDetailPage;
