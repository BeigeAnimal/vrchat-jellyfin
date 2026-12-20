import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { Card, CardBody, Button } from '@heroui/react';
import SubtitleModal, { AudioTrack, SubtitleTrack } from '../components/SubtitleModal';
import PosterCard from '../components/PosterCard';
import { useQueue } from '../context/QueueContext';
import { getPageSnapshot, setPageSnapshot, useScrollMemory } from '../utils/pageCache';

interface Episode {
  itemId: string;
  name: string | null;
  index: number | null;
  thumbnailUrl: string | null;
  hasSubtitles: boolean;
  subtitles: SubtitleTrack[];
  audioTracks?: AudioTrack[];
  videoBitrate?: number;
  videoWidth?: number;
  videoHeight?: number;
}

function formatEpisodeTitle(episode: Episode): string {
  const prefix = episode.index != null ? `E${episode.index.toString().padStart(2, '0')}: ` : '';
  return `${prefix}${episode.name || 'Unnamed Episode'}`;
}

function SeasonPage() {
  const { seasonId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const navState = (location.state || {}) as {
    showName?: string;
    showId?: string;
    backPath?: string;
    backLabel?: string;
  };
  const { addItem, addItems } = useQueue();

  const cacheKey = `season:${seasonId || ''}`;
  const initialSnap =
    navigationType === 'POP'
      ? getPageSnapshot<{
          seasonName: string;
          showId?: string;
          showName?: string;
          episodes: Episode[];
        }>(cacheKey)?.data
      : undefined;

  const [episodes, setEpisodes] = useState<Episode[]>(() => initialSnap?.episodes || []);
  const [seasonName, setSeasonName] = useState<string>(() => initialSnap?.seasonName || '');
  const [resolvedShowId, setResolvedShowId] = useState<string | undefined>(
    () => initialSnap?.showId || navState.showId,
  );
  const [resolvedShowName, setResolvedShowName] = useState<string | undefined>(
    () => initialSnap?.showName || navState.showName,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialSnap);
  const [error, setError] = useState<string | null>(null);
  const [subtitleModalOpen, setSubtitleModalOpen] = useState(false);
  const [selectedEpisode, setSelectedEpisode] = useState<Episode | null>(null);
  const hydratedIdRef = useRef<string | null>(initialSnap ? (seasonId || '') : null);

  useScrollMemory(cacheKey, !loading);

  useEffect(() => {
    if (!seasonId) return;
    if (hydratedIdRef.current === seasonId) return;

    const fetchEpisodes = async () => {
      setLoading(true);
      setError(null);

      try {
        const seasonResponse = await fetch(`/items/${seasonId}/details`);
        if (!seasonResponse.ok) {
          throw new Error(`Failed to fetch season details: ${seasonResponse.status}`);
        }
        const seasonData = await seasonResponse.json();
        const resolvedName = seasonData.name || `Season ${seasonData.index || 'Unknown'}`;
        const resolvedSeriesId: string | undefined = navState.showId || seasonData.seriesId || undefined;
        const resolvedSeriesName: string | undefined = navState.showName || seasonData.seriesName || undefined;
        setSeasonName(resolvedName);
        setResolvedShowId(resolvedSeriesId);
        setResolvedShowName(resolvedSeriesName);

        const query = resolvedSeriesId ? `?seriesId=${encodeURIComponent(resolvedSeriesId)}` : '';
        const episodesResponse = await fetch(`/seasons/${seasonId}/episodes${query}`);
        if (!episodesResponse.ok) {
          throw new Error(`Failed to fetch episodes: ${episodesResponse.status}`);
        }
        const episodesData = await episodesResponse.json();
        setEpisodes(episodesData);
        hydratedIdRef.current = seasonId;
        setPageSnapshot(cacheKey, {
          seasonName: resolvedName,
          showId: resolvedSeriesId,
          showName: resolvedSeriesName,
          episodes: episodesData,
        });
      } catch (err) {
        console.error('Error fetching episodes:', err);
        setError('Failed to load episodes. Please try again later.');
      } finally {
        setLoading(false);
      }
    };

    fetchEpisodes();
  }, [seasonId, cacheKey, navState.showId, navState.showName]);

  const contextLabel = resolvedShowName ? `${resolvedShowName} · ${seasonName}` : seasonName;

  const handleEpisodeClick = useCallback((episode: Episode) => {
    setSelectedEpisode(episode);
    setSubtitleModalOpen(true);
  }, []);

  const handleQueueEpisode = useCallback(
    (episode: Episode) => {
      addItem({
        itemId: episode.itemId,
        name: formatEpisodeTitle(episode),
        contextLabel,
        thumbnailUrl: episode.thumbnailUrl,
        videoBitrate: episode.videoBitrate,
        videoWidth: episode.videoWidth,
        videoHeight: episode.videoHeight,
        audioTracks: episode.audioTracks || [],
        subtitles: episode.subtitles || [],
      });
    },
    [addItem, contextLabel],
  );

  const handleQueueEntireSeason = () => {
    if (episodes.length === 0) return;
    addItems(
      episodes.map((ep) => ({
        itemId: ep.itemId,
        name: formatEpisodeTitle(ep),
        contextLabel,
        thumbnailUrl: ep.thumbnailUrl,
        videoBitrate: ep.videoBitrate,
        videoWidth: ep.videoWidth,
        videoHeight: ep.videoHeight,
        audioTracks: ep.audioTracks || [],
        subtitles: ep.subtitles || [],
      })),
      `Queued ${episodes.length} episode(s) from ${seasonName}`,
    );
  };

  const handleBackClick = () => {
    const idx = window.history.state?.idx;
    if (navState.backPath && typeof idx === 'number' && idx > 0) {
      navigate(-1);
    } else if (navState.backPath) {
      navigate(navState.backPath);
    } else if (resolvedShowId) {
      navigate(`/tvshow/${resolvedShowId}`);
    } else {
      navigate('/');
    }
  };

  const backButtonLabel = navState.backLabel || resolvedShowName || 'Libraries';

  if (loading) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">Loading...</h1>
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

  if (error) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <div className="mb-4">
          <Button onPress={handleBackClick} variant="ghost" className="mb-4">
            ← {backButtonLabel}
          </Button>
          <h1 className="text-2xl sm:text-3xl font-bold">{seasonName}</h1>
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
            <h1 className="text-2xl sm:text-3xl font-bold mb-1">
              {resolvedShowName ? `${resolvedShowName} — ${seasonName}` : seasonName}
            </h1>
            <p className="text-gray-400">Select an episode or add episodes to your queue</p>
          </div>
          {episodes.length > 0 && (
            <Button color="primary" onPress={handleQueueEntireSeason}>
              + Queue Entire Season ({episodes.length})
            </Button>
          )}
        </div>
      </div>

      <div className="poster-grid">
        {episodes.map((episode) => (
          <PosterCard
            key={episode.itemId}
            item={episode}
            title={formatEpisodeTitle(episode)}
            thumbnailUrl={episode.thumbnailUrl}
            hasSubtitles={episode.hasSubtitles}
            videoWidth={episode.videoWidth}
            videoHeight={episode.videoHeight}
            onOpen={handleEpisodeClick}
            actionLabel="+ Queue"
            onAction={handleQueueEpisode}
          />
        ))}
      </div>

      {episodes.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-400">No episodes found for this season.</p>
        </div>
      )}

      {selectedEpisode && (
        <SubtitleModal
          isOpen={subtitleModalOpen}
          onClose={() => setSubtitleModalOpen(false)}
          itemId={selectedEpisode.itemId}
          itemName={formatEpisodeTitle(selectedEpisode)}
          contextLabel={contextLabel}
          videoBitrate={selectedEpisode.videoBitrate}
          videoWidth={selectedEpisode.videoWidth}
          videoHeight={selectedEpisode.videoHeight}
          subtitles={selectedEpisode.subtitles}
          audioTracks={selectedEpisode.audioTracks}
        />
      )}
    </div>
  );
}

export default SeasonPage;
