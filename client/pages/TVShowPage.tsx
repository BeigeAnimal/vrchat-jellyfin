import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { Card, CardBody, Button } from '@heroui/react';
import { useQueue } from '../context/QueueContext';
import { AudioTrack, SubtitleTrack } from '../utils/tracks';
import PosterCard, { DubBadgePill, SubBadgePill } from '../components/PosterCard';
import { getPageSnapshot, setPageSnapshot, useScrollMemory } from '../utils/pageCache';

interface Season {
  itemId: string;
  name: string | null;
  index: number | null;
  thumbnailUrl: string | null;
}

interface ShowEpisodeResponse {
  itemId: string;
  name: string | null;
  index: number | null;
  seasonIndex?: number | null;
  seasonName?: string | null;
  thumbnailUrl: string | null;
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
  subtitles?: SubtitleTrack[];
  audioTracks?: AudioTrack[];
}

function formatEpisodeLabel(ep: ShowEpisodeResponse, fallbackSeason?: string): string {
  const sPrefix =
    ep.seasonIndex != null ? `S${String(ep.seasonIndex).padStart(2, '0')}` : '';
  const ePrefix = ep.index != null ? `E${String(ep.index).padStart(2, '0')}` : '';
  const code = `${sPrefix}${ePrefix}`;
  if (code) {
    return `${code}: ${ep.name || 'Unnamed Episode'}`;
  }
  return fallbackSeason ? `${fallbackSeason} - ${ep.name || 'Unnamed Episode'}` : ep.name || 'Unnamed Episode';
}

function TVShowPage() {
  const { showId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const navState = (location.state || {}) as { backPath?: string; backLabel?: string };
  const { addItems } = useQueue();

  const cacheKey = `tvshow:${showId || ''}`;
  const initialSnap =
    navigationType === 'POP'
      ? getPageSnapshot<{
          showName: string;
          parentLibraryId?: string;
          hasEnglishDub: boolean;
          isAnimeSubOnly: boolean;
          seasons: Season[];
        }>(cacheKey)?.data
      : undefined;

  const [seasons, setSeasons] = useState<Season[]>(() => initialSnap?.seasons || []);
  const [showName, setShowName] = useState<string>(() => initialSnap?.showName || '');
  const [parentLibraryId, setParentLibraryId] = useState<string | undefined>(
    () => initialSnap?.parentLibraryId,
  );
  const [hasEnglishDub, setHasEnglishDub] = useState<boolean>(() => Boolean(initialSnap?.hasEnglishDub));
  const [isAnimeSubOnly, setIsAnimeSubOnly] = useState<boolean>(() =>
    Boolean(initialSnap?.isAnimeSubOnly),
  );
  const [loading, setLoading] = useState<boolean>(() => !initialSnap);
  const [queueingTarget, setQueueingTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hydratedIdRef = useRef<string | null>(initialSnap ? (showId || '') : null);

  useScrollMemory(cacheKey, !loading);

  useEffect(() => {
    if (!showId) return;
    if (hydratedIdRef.current === showId) return;

    const fetchSeasons = async () => {
      setLoading(true);
      setError(null);

      try {
        const showResponse = await fetch(`/items/${showId}/details`);
        if (!showResponse.ok) {
          throw new Error(`Failed to fetch show details: ${showResponse.status}`);
        }
        const showData = await showResponse.json();
        const resolvedName = showData.name || 'Unknown Show';
        const resolvedParentLibraryId: string | undefined = showData.parentId || undefined;
        const resolvedDub = Boolean(showData.hasEnglishDub);
        const resolvedSubOnly = Boolean(showData.isAnimeSubOnly);
        setShowName(resolvedName);
        setParentLibraryId(resolvedParentLibraryId);
        setHasEnglishDub(resolvedDub);
        setIsAnimeSubOnly(resolvedSubOnly);

        const seasonsResponse = await fetch(`/tvshows/${showId}/seasons`);
        if (!seasonsResponse.ok) {
          throw new Error(`Failed to fetch seasons: ${seasonsResponse.status}`);
        }
        const seasonsData = await seasonsResponse.json();
        setSeasons(seasonsData);
        hydratedIdRef.current = showId;
        setPageSnapshot(cacheKey, {
          showName: resolvedName,
          parentLibraryId: resolvedParentLibraryId,
          hasEnglishDub: resolvedDub,
          isAnimeSubOnly: resolvedSubOnly,
          seasons: seasonsData,
        });
      } catch (err) {
        console.error('Error fetching seasons:', err);
        setError('Failed to load seasons. Please try again later.');
      } finally {
        setLoading(false);
      }
    };

    fetchSeasons();
  }, [showId, cacheKey]);

  const handleSeasonClick = useCallback(
    (season: Season) => {
      navigate(`/season/${season.itemId}`, {
        state: {
          showName,
          showId,
          backPath: `/tvshow/${showId}`,
          backLabel: showName || 'Show',
        },
      });
    },
    [navigate, showName, showId],
  );

  const handleQueueSeason = useCallback(
    async (season: Season) => {
      setQueueingTarget(season.itemId);
      try {
        const query = showId ? `?seriesId=${encodeURIComponent(showId)}` : '';
        const res = await fetch(`/seasons/${season.itemId}/episodes${query}`);
        if (!res.ok) throw new Error(`Failed to fetch season episodes: ${res.status}`);
        const episodes: ShowEpisodeResponse[] = await res.json();
        const seasonTitle = season.name || `Season ${season.index ?? ''}`.trim();
        addItems(
          episodes.map((ep) => ({
            itemId: ep.itemId,
            name: formatEpisodeLabel({ ...ep, seasonIndex: ep.seasonIndex ?? season.index }, seasonTitle),
            contextLabel: `${showName} · ${seasonTitle}`,
            thumbnailUrl: ep.thumbnailUrl,
            videoBitrate: ep.videoBitrate,
            videoWidth: ep.videoWidth,
            videoHeight: ep.videoHeight,
            audioTracks: ep.audioTracks || [],
            subtitles: ep.subtitles || [],
          })),
          `Queued ${episodes.length} episode(s) from ${seasonTitle}`,
        );
      } catch (err) {
        console.error('Error queueing season:', err);
        setError('Failed to queue season episodes.');
      } finally {
        setQueueingTarget(null);
      }
    },
    [addItems, showName, showId],
  );

  const handleQueueAllSeasons = async () => {
    if (!showId) return;
    setQueueingTarget('__all__');
    try {
      const res = await fetch(`/tvshows/${showId}/episodes`);
      if (!res.ok) throw new Error(`Failed to fetch show episodes: ${res.status}`);
      const episodes: ShowEpisodeResponse[] = await res.json();
      addItems(
        episodes.map((ep) => ({
          itemId: ep.itemId,
          name: formatEpisodeLabel(ep, ep.seasonName || undefined),
          contextLabel: ep.seasonName ? `${showName} · ${ep.seasonName}` : showName,
          thumbnailUrl: ep.thumbnailUrl,
          videoBitrate: ep.videoBitrate,
          videoWidth: ep.videoWidth,
          videoHeight: ep.videoHeight,
          audioTracks: ep.audioTracks || [],
          subtitles: ep.subtitles || [],
        })),
        `Queued all ${episodes.length} episode(s) of ${showName}`,
      );
    } catch (err) {
      console.error('Error queueing all seasons:', err);
      setError('Failed to queue all seasons.');
    } finally {
      setQueueingTarget(null);
    }
  };

  const handleBackClick = () => {
    const idx = window.history.state?.idx;
    if (navState.backPath && typeof idx === 'number' && idx > 0) {
      navigate(-1);
    } else if (navState.backPath) {
      navigate(navState.backPath);
    } else if (parentLibraryId) {
      navigate(`/library/${parentLibraryId}`);
    } else {
      navigate('/');
    }
  };

  const backButtonLabel = navState.backLabel || (parentLibraryId ? 'Library' : 'Libraries');

  if (loading) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">Loading...</h1>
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

  if (error && seasons.length === 0) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <div className="mb-4">
          <Button onPress={handleBackClick} variant="ghost" className="mb-4">
            ← {backButtonLabel}
          </Button>
          <h1 className="text-2xl sm:text-3xl font-bold">{showName}</h1>
        </div>
        <div className="text-red-400 text-center" role="alert">
          <p>{error}</p>
          <Button
            className="mt-4"
            color="primary"
            onPress={() => window.location.reload()}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
      <div className="mb-8">
        <Button onPress={handleBackClick} variant="ghost" className="mb-4">
          ← {backButtonLabel}
        </Button>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap mb-1">
              <h1 className="text-2xl sm:text-3xl font-bold">{showName}</h1>
              {hasEnglishDub ? <DubBadgePill /> : isAnimeSubOnly ? <SubBadgePill /> : null}
            </div>
            <p className="text-gray-400">Select a season or queue seasons to watch back-to-back</p>
          </div>
          {seasons.length > 0 && (
            <Button
              color="primary"
              isLoading={queueingTarget === '__all__'}
              isDisabled={queueingTarget !== null}
              onPress={handleQueueAllSeasons}
            >
              + Queue All Seasons
            </Button>
          )}
        </div>
        {error && (
          <p className="text-sm text-red-400 mt-2" role="alert">{error}</p>
        )}
      </div>

      <div className="poster-grid">
        {seasons.map((season) => {
          const seasonTitle = season.name || `Season ${season.index || 'Unknown'}`;
          return (
            <PosterCard
              key={season.itemId}
              item={season}
              title={seasonTitle}
              thumbnailUrl={season.thumbnailUrl}
              emptyPosterLabel="No Poster"
              onOpen={handleSeasonClick}
              actionLabel={queueingTarget === season.itemId ? 'Queueing...' : '+ Queue Season'}
              actionDisabled={queueingTarget !== null}
              onAction={handleQueueSeason}
            />
          );
        })}
      </div>

      {seasons.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-400">No seasons found for this show.</p>
        </div>
      )}
    </div>
  );
}

export default TVShowPage;
