'use client';

import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  defaultRangeExtractor,
  useWindowVirtualizer,
  type Range,
  type Virtualizer,
} from '@tanstack/react-virtual';
import { cn } from '@/lib/ui/cn';

const DEFAULT_THRESHOLD = 80;
const OVERSCAN = 8;
type VirtualItemKey = string | number;

interface VirtualListProps<T> {
  items: T[];
  estimateSize: (index: number) => number;
  renderItem: (item: T, index: number, virtualized: boolean) => ReactNode;
  getItemKey: (item: T, index: number) => VirtualItemKey;
  className?: string;
  itemClassName?: string;
  columns?: 1 | 2;
  pinnedIndex?: number;
  scrollRequest?: number;
  threshold?: number;
  ariaLabel?: string;
  getItemDisabled?: (item: T, index: number) => boolean;
  onActivate?: (item: T, index: number) => void;
}

export function VirtualList<T>({
  items,
  estimateSize,
  renderItem,
  getItemKey,
  className,
  itemClassName,
  columns = 1,
  pinnedIndex,
  scrollRequest,
  threshold = DEFAULT_THRESHOLD,
  ariaLabel,
  getItemDisabled,
  onActivate,
}: VirtualListProps<T>) {
  if (items.length < threshold) {
    return (
      <div className={cn('grid gap-1', columns === 2 && 'grid-cols-2', className)}>
        {items.map((item, index) => (
          <Fragment key={getItemKey(item, index)}>{renderItem(item, index, false)}</Fragment>
        ))}
      </div>
    );
  }

  return (
    <VirtualWindowList
      key={`${columns}:${getListSignature(items, getItemKey)}`}
      items={items}
      estimateSize={estimateSize}
      renderItem={renderItem}
      getItemKey={getItemKey}
      className={className}
      itemClassName={itemClassName}
      columns={columns}
      pinnedIndex={pinnedIndex}
      scrollRequest={scrollRequest}
      ariaLabel={ariaLabel}
      getItemDisabled={getItemDisabled}
      onActivate={onActivate}
    />
  );
}

function VirtualWindowList<T>({
  items,
  estimateSize,
  renderItem,
  getItemKey,
  className,
  itemClassName,
  columns = 1,
  pinnedIndex,
  scrollRequest,
  ariaLabel,
  getItemDisabled,
  onActivate,
}: Omit<VirtualListProps<T>, 'threshold'>) {
  const [parentElement, setParentElement] = useState<HTMLDivElement | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [listFocused, setListFocused] = useState(false);
  const listId = useId();
  const scrollMargin = parentElement?.offsetTop ?? 0;
  const pinnedRow = pinnedIndex === undefined ? undefined : Math.floor(pinnedIndex / columns);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const rows = defaultRangeExtractor(range);
      if (pinnedRow === undefined || rows.includes(pinnedRow)) return rows;
      return [...rows, pinnedRow].sort((a, b) => a - b);
    },
    [pinnedRow]
  );

  const virtualizer = useWindowVirtualizer({
    count: Math.ceil(items.length / columns),
    estimateSize,
    getItemKey: (row) => getItemKey(items[row * columns], row * columns),
    indexAttribute: 'data-row-index',
    rangeExtractor,
    overscan: OVERSCAN,
    scrollMargin,
  });

  useEffect(() => {
    if (pinnedIndex === undefined || !parentElement) return;
    return scrollToMeasuredRow(virtualizer, Math.floor(pinnedIndex / columns));
  }, [columns, parentElement, pinnedIndex, scrollRequest, virtualizer]);

  const boundedActiveIndex = Math.min(activeIndex, Math.max(0, items.length - 1));

  const moveActive = (nextIndex: number, direction: 1 | -1) => {
    let bounded = Math.max(0, Math.min(items.length - 1, nextIndex));
    while (
      getItemDisabled?.(items[bounded], bounded) &&
      bounded + direction >= 0 &&
      bounded + direction < items.length
    ) {
      bounded += direction;
    }
    if (getItemDisabled?.(items[bounded], bounded)) return;
    setActiveIndex(bounded);
    virtualizer.scrollToIndex(Math.floor(bounded / columns), { align: 'auto' });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !onActivate || items.length === 0) return;

    if (event.key === 'ArrowDown' || (columns === 2 && event.key === 'ArrowRight')) {
      event.preventDefault();
      moveActive(boundedActiveIndex + (event.key === 'ArrowDown' ? columns : 1), 1);
    } else if (event.key === 'ArrowUp' || (columns === 2 && event.key === 'ArrowLeft')) {
      event.preventDefault();
      moveActive(boundedActiveIndex - (event.key === 'ArrowUp' ? columns : 1), -1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveActive(0, 1);
    } else if (event.key === 'End') {
      event.preventDefault();
      moveActive(items.length - 1, -1);
    } else if (event.key === 'PageDown') {
      event.preventDefault();
      moveActive(boundedActiveIndex + 10, 1);
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      moveActive(boundedActiveIndex - 10, -1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const item = items[boundedActiveIndex];
      if (!getItemDisabled?.(item, boundedActiveIndex)) {
        onActivate(item, boundedActiveIndex);
      }
    }
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setListFocused(false);
    }
  };

  return (
    <div
      ref={setParentElement}
      className={cn(
        'relative outline-none focus-visible:ring-2 focus-visible:ring-accent',
        className
      )}
      data-virtual-list=""
      tabIndex={onActivate ? 0 : undefined}
      role="list"
      aria-label={ariaLabel}
      onFocus={(event) => setListFocused(event.target === event.currentTarget)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((row) => {
        const start = row.index * columns;

        return (
          <div
            key={row.key}
            ref={virtualizer.measureElement}
            data-row-index={row.index}
            role="presentation"
            className={cn(
              'absolute left-0 top-0 grid w-full gap-x-2',
              columns === 2 && 'grid-cols-2',
              itemClassName
            )}
            style={{
              transform: `translateY(${row.start - scrollMargin}px)`,
            }}
          >
            {items.slice(start, start + columns).map((item, offset) => {
              const index = start + offset;
              const key = getItemKey(item, index);
              const showActive = listFocused && index === boundedActiveIndex;

              return (
                <div
                  key={key}
                  id={`${listId}-${key}`}
                  data-index={index}
                  data-virtual-item=""
                  data-active={showActive ? '' : undefined}
                  role="listitem"
                  aria-current={showActive ? 'true' : undefined}
                  aria-posinset={index + 1}
                  aria-setsize={items.length}
                  className={cn(
                    'min-w-0 rounded-lg',
                    showActive && 'ring-2 ring-accent ring-offset-2 ring-offset-background'
                  )}
                >
                  {renderItem(item, index, true)}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function scrollToMeasuredRow(virtualizer: Virtualizer<Window, Element>, row: number) {
  const previousSizeChangeAdjustment = virtualizer.shouldAdjustScrollPositionOnItemSizeChange;
  // TanStack measurement corrections can undo the jump before the next frame.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  let settleFrame = 0;
  const restoreAdjustment = () => {
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = previousSizeChangeAdjustment;
  };
  const frame = requestAnimationFrame(() => {
    virtualizer.scrollToIndex(row, { align: 'center' });
    settleFrame = requestAnimationFrame(restoreAdjustment);
  });
  return () => {
    cancelAnimationFrame(frame);
    cancelAnimationFrame(settleFrame);
    restoreAdjustment();
  };
}

function getListSignature<T>(items: T[], getItemKey: (item: T, index: number) => VirtualItemKey) {
  if (items.length === 0) return '0';
  const lastIndex = items.length - 1;
  return `${items.length}:${String(getItemKey(items[0], 0))}:${String(getItemKey(items[lastIndex], lastIndex))}`;
}
