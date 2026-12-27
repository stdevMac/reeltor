'use client';

import { useRef } from 'react';
import { CaretLeft, CaretRight, DotsSixVertical, MagicWand, Star } from '@phosphor-icons/react';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Photo } from './media-types';

export interface FilmstripLabels {
  prev: string;
  next: string;
  reorderHint: string;
  cover: string;
  aiBadge: string;
}

export function MediaFilmstrip({
  photos,
  activeId,
  coverId,
  labels,
  onSelect,
  onDragEnd,
  reorderEnabled = true,
}: {
  photos: Photo[];
  activeId: string | null;
  coverId: string | null;
  labels: FilmstripLabels;
  onSelect: (id: string) => void;
  onDragEnd: (e: DragEndEvent) => void;
  reorderEnabled?: boolean;
}) {
  const scrollerRef = useRef<HTMLUListElement>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } }),
  );

  function nudge(dir: -1 | 1) {
    scrollerRef.current?.scrollBy({ left: dir * 320, behavior: 'smooth' });
  }

  return (
    <div className="relative">
      <button
        type="button"
        aria-label={labels.prev}
        onClick={() => nudge(-1)}
        className="absolute left-0 top-1/2 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-neutral-100 backdrop-blur-md transition-colors duration-150 ease-out hover:bg-black/80"
      >
        <CaretLeft size={16} weight="bold" aria-hidden="true" />
      </button>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={reorderEnabled ? onDragEnd : undefined}
      >
        <SortableContext items={photos.map((p) => p.id)} strategy={horizontalListSortingStrategy}>
          <ul
            ref={scrollerRef}
            className="flex gap-3 overflow-x-auto scroll-smooth px-11 pb-2"
          >
            {photos.map((photo, i) => (
              <FilmstripThumb
                key={photo.id}
                photo={photo}
                index={i}
                isActive={photo.id === activeId}
                isCover={photo.id === coverId}
                labels={labels}
                onSelect={() => onSelect(photo.id)}
                reorderEnabled={reorderEnabled}
              />
            ))}
          </ul>
        </SortableContext>
      </DndContext>
      <button
        type="button"
        aria-label={labels.next}
        onClick={() => nudge(1)}
        className="absolute right-0 top-1/2 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-neutral-100 backdrop-blur-md transition-colors duration-150 ease-out hover:bg-black/80"
      >
        <CaretRight size={16} weight="bold" aria-hidden="true" />
      </button>
    </div>
  );
}

function FilmstripThumb({
  photo,
  index,
  isActive,
  isCover,
  labels,
  onSelect,
  reorderEnabled,
}: {
  photo: Photo;
  index: number;
  isActive: boolean;
  isCover: boolean;
  labels: FilmstripLabels;
  onSelect: () => void;
  reorderEnabled: boolean;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: photo.id,
  });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };
  const src = photo.touchedUrl ?? photo.url ?? '';

  return (
    <li ref={setNodeRef} style={style} className="relative shrink-0">
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={isActive}
        className={
          'relative block h-[72px] w-[104px] overflow-hidden rounded-xl border transition-colors duration-150 ease-out ' +
          (isActive ? 'border-sand-200 ring-2 ring-sand-200/50' : 'border-white/[0.08] hover:border-white/20')
        }
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={photo.caption ?? ''} className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full items-center justify-center font-mono text-xs text-neutral-500">—</span>
        )}
        <span className="absolute left-1 top-1 grid h-5 min-w-5 place-items-center rounded-md bg-black/75 px-1 font-mono text-[11px] tabular-nums text-neutral-100">
          {index + 1}
        </span>
        {isCover && (
          <span
            title={labels.cover}
            className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-md bg-sand-200 text-neutral-950"
          >
            <Star size={11} weight="fill" aria-hidden="true" />
          </span>
        )}
        {photo.touchedUpR2Key && !isCover && (
          <span
            title={labels.aiBadge}
            className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-md bg-sand-100/90 text-neutral-950"
          >
            <MagicWand size={10} weight="fill" aria-hidden="true" />
          </span>
        )}
      </button>
      {reorderEnabled && (
        <button
          type="button"
          aria-label={labels.reorderHint}
          className="absolute -bottom-2 left-1/2 inline-flex h-9 w-9 -translate-x-1/2 cursor-grab touch-none items-center justify-center rounded-full border border-white/10 bg-black/80 text-neutral-100 backdrop-blur-md transition-colors duration-150 ease-out hover:bg-black/90 active:cursor-grabbing"
          {...attributes}
          {...listeners}
        >
          <DotsSixVertical size={16} weight="bold" aria-hidden="true" />
        </button>
      )}
    </li>
  );
}
