/**
 * Right-hand transcript columns: scrollbar, blank spacer, timeline rail.
 * Extracted verbatim from entry.mjs at v0.92.0.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { scrollbarLines, timelinePrefix, timelineContext } from './transcript-model.mjs';
import { useClickArea } from './click-area.mjs';
import { TIMELINE_WIDTH } from './rail.mjs';

const h = React.createElement;

export function TranscriptScrollbar({ height, total, visible, top, registerClickArea, onScrollTo, t }) {
  const ref = React.useRef(null);

  useClickArea(ref, {
    key: 'transcript-scrollbar',
    kind: 'scrollbar',
    registerClickArea,
    build: (box) => ({
      onScrollTo: (row) => {
        const span = Math.max(1, box.height - 1);
        const fraction = Math.max(0, Math.min(1, (row - box.y) / span));
        onScrollTo(fraction);
      },
    }),
    deps: [onScrollTo],
  });

  const lines = scrollbarLines(top, total, visible);
  return h(Box, { ref, width: 1, height, flexShrink: 0, flexDirection: 'column' },
    lines.map((ch, i) => h(Text, { key: i, color: ch === '┃' ? (t.primary || '#FFD700') : t.muted }, ch)));
}

export function BlankColumn({ width, height }) {
  return h(Box, {
    width,
    height,
    flexShrink: 0,
    flexDirection: 'column',
  },
    ...Array.from({ length: Math.max(0, height) }, (_, i) =>
      h(Text, { key: i, width }, '\u00A0'.repeat(Math.max(1, width)))));
}

export function TimelineRail({
  buckets, height, activeBucket, registerClickArea, onJump, t,
}) {
  const [scroll, setScroll] = React.useState(0);
  const ref = React.useRef(null);
  const manualRef = React.useRef(false);
  const [selectedBucket, setSelectedBucket] = React.useState(() =>
    buckets.length ? Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0)) : null);

  // The year and month headers are pinned. Reserving both rows regardless of
  // which bucket is selected stops a click from changing the bucket window and
  // shifting the rail under the pointer.
  const headerRows = buckets.length ? 2 : 0;
  const markerBudget = height >= 4 ? 2 : 0;
  const windowSize = Math.max(1, height - headerRows - markerBudget);
  const scrollMode = buckets.length > windowSize;
  const maxScroll = Math.max(0, buckets.length - 1);
  const clampedScroll = Math.max(0, Math.min(maxScroll, Number(scroll) || 0));
  const windowStart = headerRows
    ? Math.max(headerRows, clampedScroll)
    : clampedScroll;
  const actualWindow = buckets.length
    ? Math.max(0, Math.min(windowSize, buckets.length - windowStart))
    : 0;
  const context = timelineContext(buckets, Math.min(windowStart, Math.max(0, buckets.length - 1)));

  React.useEffect(() => {
    // Follow the transcript until the user clicks or wheels the rail. After
    // that, freeze the rail window so its segment does not jump.
    if (!scrollMode) {
      manualRef.current = false;
      if (scroll !== 0) setScroll(0);
      return;
    }
    if (manualRef.current) {
      if (scroll > maxScroll) setScroll(maxScroll);
      return;
    }
    const idx = Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0));
    let anchor = idx;
    if (buckets[idx] && buckets[idx].level > 2) {
      for (let j = idx; j >= 0; j -= 1) {
        if (buckets[j].level === 2) { anchor = j; break; }
      }
    }
    const next = Math.max(headerRows, Math.min(maxScroll, anchor));
    if (next !== scroll) setScroll(next);
  }, [scrollMode, actualWindow, activeBucket, buckets.length, scroll, maxScroll, headerRows]);

  React.useEffect(() => {
    if (!manualRef.current && buckets.length) {
      setSelectedBucket(Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0)));
    }
  }, [activeBucket, buckets.length]);

  const hasAbove = markerBudget > 0 && scrollMode && windowStart > headerRows;
  const hasBelow = markerBudget > 0 && scrollMode && windowStart + actualWindow < buckets.length;
  const windowItems = buckets.slice(windowStart, windowStart + actualWindow);
  const rows = [];
  let y = 0;
  if (headerRows > 0 && context.yearLabel) {
    rows.push({ key: 'timeline-year', start: y, rows: 1, bucket: context.yearIndex, header: true });
    y += 1;
  }
  if (headerRows > 1 && context.monthLabel) {
    rows.push({ key: 'timeline-month', start: y, rows: 1, bucket: context.monthIndex, header: true });
    y += 1;
  }
  if (hasAbove) { rows.push({ key: 'above', start: y, rows: 1 }); y += 1; }
  for (let i = 0; i < windowItems.length; i += 1) {
    rows.push({ key: windowItems[i].key, start: y, rows: 1, bucket: windowStart + i });
    y += 1;
  }
  const bucketsKey = buckets.map((bucket) => bucket.key).join('\u001f');

  useClickArea(ref, {
    key: 'timeline',
    kind: 'timeline',
    registerClickArea,
    build: () => ({
      buckets,
      rows,
      onJump: (bucketIndex) => {
        manualRef.current = true;
        const selected = Math.max(0, Math.min(buckets.length - 1, Number(bucketIndex) || 0));
        setSelectedBucket(selected);
        const bucket = buckets[selected];
        onJump(bucket ? bucket.index : selected);
      },
      onScroll: (delta) => {
        manualRef.current = true;
        setScroll((current) => Math.max(headerRows, Math.min(maxScroll, current + delta)));
      },
    }),
    deps: [scroll, bucketsKey, rows.length, actualWindow, maxScroll, onJump, headerRows],
  });

  const marker = (glyph, key) => h(Text, {
    key, width: TIMELINE_WIDTH, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, glyph);

  const header = [];
  if (headerRows > 0 && context.yearLabel) {
    const selected = selectedBucket === context.yearIndex;
    header.push(h(Text, {
      key: 'timeline-year',
      width: TIMELINE_WIDTH,
      color: selected ? (t.primary || '#FFD700') : t.muted,
      bold: selected,
      dimColor: !selected,
      wrap: 'truncate-end',
    }, context.yearLabel));
  }
  if (headerRows > 1 && context.monthLabel) {
    const selected = selectedBucket === context.monthIndex;
    header.push(h(Text, {
      key: 'timeline-month',
      width: TIMELINE_WIDTH,
      color: selected ? t.text : t.muted,
      bold: selected,
      dimColor: !selected,
      wrap: 'truncate-end',
    }, `${timelinePrefix(1)}${context.monthLabel}`));
  }

  return h(Box, { ref, width: TIMELINE_WIDTH, height, flexShrink: 0, flexDirection: 'column' },
    ...header,
    hasAbove ? marker('▲', 'timeline-above') : null,
    ...windowItems.map((bucket, i) => {
      const index = windowStart + i;
      const selected = selectedBucket === index;
      return h(Text, {
        key: bucket.key,
        width: TIMELINE_WIDTH,
        color: selected ? (bucket.level === 0 ? (t.primary || '#FFD700') : t.text) : t.muted,
        bold: selected,
        dimColor: !selected,
        wrap: 'truncate-end',
      }, `${timelinePrefix(bucket.level)}${bucket.label}`);
    }),
    hasBelow ? marker('▼', 'timeline-below') : null);
}
