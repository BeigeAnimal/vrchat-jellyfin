import React, { useState, useEffect, useRef } from 'react';
import { ResolutionBadge, getResolutionBadge } from '../utils/tracks';

export function ResolutionBadgePill({
  width,
  height,
  badge: explicitBadge,
  className = '',
}: {
  width?: number | null;
  height?: number | null;
  badge?: ResolutionBadge | null;
  className?: string;
}) {
  const badge = explicitBadge !== undefined ? explicitBadge : getResolutionBadge(width, height);
  if (!badge) return null;

  return (
    <span
      className={`inline-flex items-center justify-center min-w-[2rem] rounded px-2 py-1 text-xs font-semibold leading-none text-white shadow-sm ${
        badge === '4K' ? 'bg-amber-600' : 'bg-sky-600'
      } ${className}`}
    >
      {badge}
    </span>
  );
}

export function DubBadgePill({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center justify-center min-w-[2rem] rounded px-2 py-1 text-xs font-semibold leading-none bg-emerald-600 text-white shadow-sm ${className}`}
    >
      DUB
    </span>
  );
}

export function SubBadgePill({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center justify-center min-w-[2rem] rounded px-2 py-1 text-xs font-semibold leading-none bg-red-600 text-white shadow-sm ${className}`}
    >
      SUB
    </span>
  );
}

interface PosterCardProps<T> {
  item: T;
  title: string;
  thumbnailUrl: string | null;
  emptyPosterLabel?: string;
  hasSubtitles?: boolean;
  hasEnglishDub?: boolean;
  isAnimeSubOnly?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  topLeftTag?: string;
  topRightPill?: string | number;
  onOpen: (item: T) => void;
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: (item: T) => void;
}

function PosterCardInner<T>({
  item,
  title,
  thumbnailUrl,
  emptyPosterLabel = 'No Image',
  hasSubtitles = false,
  hasEnglishDub = false,
  isAnimeSubOnly = false,
  videoWidth,
  videoHeight,
  topLeftTag,
  topRightPill,
  onOpen,
  actionLabel,
  actionDisabled = false,
  onAction,
}: PosterCardProps<T>) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [thumbnailUrl]);

  const qualityBadge = topLeftTag ? null : getResolutionBadge(videoWidth, videoHeight);

  return (
    <div className="media-card bg-gray-800 hover:bg-gray-700/70 rounded-xl overflow-hidden flex flex-col border border-gray-700/60 hover:border-gray-600 transition-colors">
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="flex flex-col justify-start items-stretch w-full text-center flex-1 group cursor-pointer"
      >
        <div className="aspect-[2/3] w-full shrink-0 bg-gray-700 overflow-hidden relative">
          {thumbnailUrl && !failed ? (
            <img
              ref={imgRef}
              src={thumbnailUrl}
              alt={title}
              width={300}
              height={450}
              loading="lazy"
              decoding="async"
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
              className={`block w-full h-full object-cover transform-gpu group-hover:scale-105 transition-[transform,opacity] duration-200 ease-out ${
                loaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-gray-500 text-sm">
              {emptyPosterLabel}
            </div>
          )}

          {topLeftTag && (
            <div className="absolute top-2 left-2 bg-purple-600 text-white text-xs font-semibold leading-none px-2 py-1 rounded shadow-sm">
              {topLeftTag}
            </div>
          )}

          {(topRightPill != null || qualityBadge || hasEnglishDub || isAnimeSubOnly || hasSubtitles) && (
            <div className="absolute top-2 right-2 flex flex-col items-end gap-1.5">
              {topRightPill != null ? (
                <div className="bg-gray-900/85 border border-gray-600/80 text-gray-100 text-xs px-2 py-0.5 rounded-full">
                  {topRightPill}
                </div>
              ) : (
                <>
                  {qualityBadge && <ResolutionBadgePill badge={qualityBadge} />}
                  {hasEnglishDub ? <DubBadgePill /> : isAnimeSubOnly ? <SubBadgePill /> : null}
                  {hasSubtitles && (
                    <span className="inline-flex items-center justify-center min-w-[2rem] rounded px-2 py-1 text-xs font-semibold leading-none bg-blue-600 text-white shadow-sm">
                      CC
                    </span>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="p-3 w-full flex-1 flex items-center justify-center">
          <h3 className="font-medium text-sm text-center line-clamp-2" title={title}>
            {title}
          </h3>
        </div>
      </button>

      {actionLabel && onAction && (
        <div className="px-3 pb-3">
          <button
            type="button"
            disabled={actionDisabled}
            onClick={() => onAction(item)}
            className="w-full py-1.5 text-xs font-medium bg-gray-900/55 hover:bg-blue-600 border border-gray-600/50 hover:border-blue-500 disabled:opacity-50 text-gray-200 hover:text-white rounded-md transition-colors cursor-pointer"
          >
            {actionLabel}
          </button>
        </div>
      )}
    </div>
  );
}

const PosterCard = React.memo(PosterCardInner) as typeof PosterCardInner;

export default PosterCard;
