import React, { useState, useRef, useEffect } from 'react';

export interface GenreOption {
  id: string;
  name: string;
}

interface GenreFilterBarProps {
  genres: GenreOption[];
  selectedIds: string[];
  disabled?: boolean;
  onToggle: (genreId: string) => void;
  onClear: () => void;
}

function GenreFilterBar({
  genres,
  selectedIds,
  disabled = false,
  onToggle,
  onClear,
}: GenreFilterBarProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  if (genres.length === 0) return null;

  const selectedSet = new Set(selectedIds);
  const selectedNames = selectedIds
    .map((id) => genres.find((g) => g.id === id)?.name)
    .filter((name): name is string => Boolean(name));

  let buttonSummary = 'All';
  if (selectedNames.length === 1) {
    buttonSummary = selectedNames[0];
  } else if (selectedNames.length === 2) {
    buttonSummary = `${selectedNames[0]}, ${selectedNames[1]}`;
  } else if (selectedNames.length > 2) {
    buttonSummary = `${selectedNames.length} selected`;
  }

  return (
    <div ref={containerRef} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`inline-flex items-center gap-2 text-xs sm:text-sm font-medium bg-gray-800/90 hover:bg-gray-800 border px-3 py-2 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
          selectedIds.length > 0
            ? 'border-blue-500 text-white'
            : 'border-gray-700 hover:border-gray-600 text-gray-200'
        }`}
      >
        <span className="text-gray-400">Genres:</span>
        <span className="max-w-[160px] truncate">{buttonSummary}</span>
        {selectedIds.length > 0 && (
          <span className="inline-flex items-center justify-center rounded-full bg-blue-600 text-white text-[11px] font-semibold px-1.5 min-w-[1.25rem] h-4 leading-none">
            {selectedIds.length}
          </span>
        )}
        <svg
          className={`w-4 h-4 text-gray-400 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {isOpen && (
        <div
          role="listbox"
          aria-multiselectable="true"
          aria-label="Filter by genre"
          className="absolute left-0 mt-1.5 w-60 max-h-80 overflow-y-auto overscroll-contain bg-gray-900 border border-gray-700 rounded-lg shadow-2xl z-40 py-1"
        >
          <button
            type="button"
            role="option"
            aria-selected={selectedIds.length === 0}
            onClick={() => {
              onClear();
              setIsOpen(false);
            }}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-xs sm:text-sm transition-colors cursor-pointer ${
              selectedIds.length === 0
                ? 'bg-blue-600/20 text-blue-300 font-semibold'
                : 'text-gray-200 hover:bg-gray-800'
            }`}
          >
            <span>All Genres</span>
            <span className="text-[11px] text-gray-400">
              {selectedIds.length === 0 ? '✓' : 'Clear'}
            </span>
          </button>

          <div className="my-1 border-t border-gray-800" />

          {genres.map((genre) => {
            const isActive = selectedSet.has(genre.id);
            return (
              <button
                key={genre.id}
                type="button"
                role="option"
                aria-selected={isActive}
                onClick={() => onToggle(genre.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-xs sm:text-sm transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-blue-600/20 text-white font-medium'
                    : 'text-gray-300 hover:bg-gray-800 hover:text-white'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex items-center justify-center w-4 h-4 rounded border shrink-0 text-[10px] ${
                    isActive
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-gray-800 border-gray-600 text-transparent'
                  }`}
                >
                  ✓
                </span>
                <span className="truncate">{genre.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default React.memo(GenreFilterBar);
