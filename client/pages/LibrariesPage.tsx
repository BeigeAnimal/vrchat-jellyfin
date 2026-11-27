import React, { useEffect, useState, useRef } from 'react';
import { Card, CardBody, CardHeader, Button } from '@heroui/react';
import { useNavigate, useNavigationType } from 'react-router-dom';
import { getPageSnapshot, setPageSnapshot, useScrollMemory } from '../utils/pageCache';

interface Library {
  itemId: string;
  name: string | null;
  type: string;
  thumbnailUrl: string | null;
}

const BROWSEABLE = new Set(['movies', 'tvshows', 'boxsets']);

function libraryLabel(type: string): string {
  const t = (type || '').toLowerCase();
  if (t === 'movies') return 'movies';
  if (t === 'tvshows') return 'TV shows';
  if (t === 'boxsets') return 'collections';
  return 'media';
}

function LibrariesPage() {
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const initialSnap =
    navigationType === 'POP' ? getPageSnapshot<Library[]>('libraries')?.data : undefined;

  const [libraries, setLibraries] = useState<Library[]>(() => initialSnap || []);
  const [loading, setLoading] = useState<boolean>(() => !initialSnap);
  const [error, setError] = useState<string | null>(null);
  const hydratedRef = useRef<boolean>(Boolean(initialSnap));

  useScrollMemory('libraries', !loading);

  useEffect(() => {
    if (hydratedRef.current) return;
    const fetchLibraries = async () => {
      try {
        const response = await fetch('/libraries');
        if (!response.ok) {
          const body = await response.json().catch(() => null);
          const msg = body?.error || `Failed to fetch libraries (${response.status})`;
          throw new Error(msg);
        }
        const data: Library[] = await response.json();
        const filtered = data.filter((lib) => BROWSEABLE.has((lib.type || '').toLowerCase()));
        setLibraries(filtered);
        hydratedRef.current = true;
        setPageSnapshot('libraries', filtered);
      } catch (err) {
        console.error('Error fetching libraries:', err);
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Failed to load libraries. Please try again later.',
        );
      } finally {
        setLoading(false);
      }
    };

    fetchLibraries();
  }, []);

  const handleLibraryClick = (library: Library) => {
    if ((library.type || '').toLowerCase() === 'boxsets') {
      navigate('/collections');
      return;
    }
    navigate(`/library/${library.itemId}`, {
      state: { libraryName: library.name, libraryType: library.type },
    });
  };

  if (loading) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">VRChat Jellyfin</h1>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
          {[1, 2, 3].map((i) => (
            <Card key={i} className="bg-gray-800 animate-pulse">
              <CardHeader>
                <div className="h-6 bg-gray-700 rounded w-2/3" />
              </CardHeader>
              <CardBody>
                <div className="aspect-video bg-gray-700 rounded mb-4" />
                <div className="h-4 bg-gray-700 rounded w-1/2" />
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
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">VRChat Jellyfin</h1>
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

  if (libraries.length === 0) {
    return (
      <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
        <h1 className="text-2xl sm:text-3xl font-bold mb-8">VRChat Jellyfin</h1>
        <div className="text-center py-12 text-gray-400">
          <p>No movie or TV libraries found on this Jellyfin account.</p>
        </div>
      </div>
    );
  }

  const hasCollectionsLibrary = libraries.some(
    (lib) => (lib.type || '').toLowerCase() === 'boxsets',
  );

  return (
    <div className="p-4 sm:p-8 lg:px-10 max-w-[1860px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold mb-2">VRChat Jellyfin</h1>
          <p className="text-gray-400">Pick a library or collection, mint a stream URL, paste it into VRChat.</p>
        </div>
        {!hasCollectionsLibrary && (
          <Button variant="flat" color="primary" onPress={() => navigate('/collections')}>
            Browse Collections →
          </Button>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4 sm:gap-6">
        {libraries.map((library) => (
          <Card
            key={library.itemId}
            isPressable
            className="bg-gray-800 hover:bg-gray-700 transition-colors"
            onPress={() => handleLibraryClick(library)}
          >
            <CardHeader>
              <h2 className="text-xl font-semibold">{library.name || 'Unnamed Library'}</h2>
            </CardHeader>
            <CardBody>
              <div className="aspect-video bg-gray-700 rounded mb-4 overflow-hidden flex items-center justify-center">
                {library.thumbnailUrl ? (
                  <img
                    src={library.thumbnailUrl}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.target as HTMLImageElement).style.display = 'none';
                    }}
                  />
                ) : (
                  <span className="text-gray-500 text-sm">No artwork</span>
                )}
              </div>
              <p className="text-gray-300">
                Browse {libraryLabel(library.type)}
              </p>
            </CardBody>
          </Card>
        ))}
      </div>
    </div>
  );
}

export default LibrariesPage;
