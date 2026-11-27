import React, { useState } from 'react';
import { Routes, Route, Link, useLocation } from 'react-router-dom';
import LibrariesPage from './pages/LibrariesPage';
import LibraryPage from './pages/LibraryPage';
import CollectionsPage from './pages/CollectionsPage';
import CollectionDetailPage from './pages/CollectionDetailPage';
import TVShowPage from './pages/TVShowPage';
import SeasonPage from './pages/SeasonPage';
import { QueueProvider, useQueue } from './context/QueueContext';
import QueueDrawer from './components/QueueDrawer';
import { PREFERRED_AUDIO_LANGUAGES } from './utils/tracks';

function PreferredAudioSelect() {
  const { preferredAudioLang, setPreferredAudioLang } = useQueue();

  return (
    <select
      aria-label="Preferred audio language"
      title="Preferred audio track language (Not set uses each video's default)"
      value={preferredAudioLang}
      onChange={(e) => setPreferredAudioLang(e.target.value)}
      className={`px-2.5 py-1.5 rounded-md text-xs font-medium bg-gray-800 hover:bg-gray-700 border text-gray-200 hover:text-white focus:outline-none focus:border-blue-500 transition-colors cursor-pointer ${
        preferredAudioLang ? 'border-blue-500/70 text-white' : 'border-gray-700'
      }`}
    >
      <option value="">Audio: Not set (Default)</option>
      {PREFERRED_AUDIO_LANGUAGES.map((lang) => (
        <option key={lang.code} value={lang.code}>
          {lang.flag} Audio: {lang.label}
        </option>
      ))}
    </select>
  );
}

function App() {
  const [signingOut, setSigningOut] = useState(false);
  const location = useLocation();
  const isCollections = location.pathname.startsWith('/collections');

  const handleLockWebUi = async () => {
    setSigningOut(true);
    try {
      await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // Redirect to /login even if request fails
    } finally {
      window.location.replace('/login');
    }
  };

  return (
    <QueueProvider>
      <div className="min-h-screen bg-gray-900 text-white pb-20">
        <header className="border-b border-gray-800 bg-gray-900/95 sticky top-0 z-30">
          <div className="max-w-[1860px] mx-auto px-4 sm:px-8 lg:px-10 h-12 flex items-center justify-between gap-4">
            <div className="flex items-center gap-4 sm:gap-6">
              <Link to="/" className="text-sm font-semibold tracking-tight text-gray-100 hover:text-white">
                VRChat Jellyfin
              </Link>
              <nav aria-label="Main navigation" className="flex items-center gap-1">
                <Link
                  to="/"
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    !isCollections
                      ? 'bg-gray-800 text-white'
                      : 'text-gray-400 hover:text-white hover:bg-gray-800/60'
                  }`}
                >
                  Libraries
                </Link>
                <Link
                  to="/collections"
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    isCollections
                      ? 'bg-gray-800 text-white'
                      : 'text-gray-400 hover:text-white hover:bg-gray-800/60'
                  }`}
                >
                  Collections
                </Link>
              </nav>
            </div>
            <div className="flex items-center gap-2">
              <PreferredAudioSelect />
              <button
                type="button"
                disabled={signingOut}
                onClick={handleLockWebUi}
                className="px-3 py-1.5 rounded-md text-xs font-medium bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 hover:text-white transition-colors cursor-pointer disabled:opacity-50"
              >
                {signingOut ? 'Locking...' : 'Lock / Sign Out'}
              </button>
            </div>
          </div>
        </header>
        <Routes>
          <Route path="/" element={<LibrariesPage />} />
          <Route path="/library/:libraryId" element={<LibraryPage />} />
          <Route path="/collections" element={<CollectionsPage />} />
          <Route path="/collections/:collectionId" element={<CollectionDetailPage />} />
          <Route path="/tvshow/:showId" element={<TVShowPage />} />
          <Route path="/season/:seasonId" element={<SeasonPage />} />
        </Routes>
        <QueueDrawer />
      </div>
    </QueueProvider>
  );
}

export default App;
