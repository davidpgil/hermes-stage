/**
 * Right-hand transcript columns: scrollbar, blank spacer, timeline rail.
 * Extracted verbatim from entry.mjs at v0.92.0.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { scrollbarLines, timelinePrefix } from './transcript-model.mjs';
import { useClickArea } from './click-area.mjs';
import { TIMELINE_WIDTH } from './rail.mjs';

const h = React.createElement;

export function TranscriptScrollbar({
  height, total, visible, top, registerClickArea, onScrollTo, t, segments = null, onJumpToProfile = null,
}) {
  const ref = React.useRef(null);

  useClickArea(ref, {
    key: 'transcript-scrollbar',
    kind: 'scrollbar',
    registerClickArea,
    padX: 1,
    build: (box) => ({
      onScrollTo: (row, modifier = 0) => {
        const index = Math.max(0, Math.min((segments ? segments.length : 0) - 1, Math.floor(row - box.y)));
        const segment = segments && segments[index];
        if ((modifier & 8) && segment && segment.speaker && onJumpToProfile) {
          onJumpToProfile(segment.speaker);
          return;
        }
        const span = Math.max(1, box.height - 1);
        const fraction = Math.max(0, Math.min(1, (row - box.y) / span));
        onScrollTo(fraction);
      },
    }),
    deps: [onScrollTo, segments, onJumpToProfile],
  });

  const lines = scrollbarLines(top, total, visible);
  const padded = Array.from({ length: Math.max(0, height) }, (_, i) => lines[i] || '\u00A0');
  return h(Box, { ref, width: 3, height, flexShrink: 0, flexDirection: 'column' },
    padded.map((ch, i) => {
      const thumb = ch === '┃';
      const segment = segments && segments[i];
      const color = thumb ? '#ffffff' : ((segment && segment.color) || t.muted);
      return h(Text, { key: i, color, wrap: 'truncate-end' }, thumb ? '██ ' : ` ${ch} `);
    }));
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
  const ref = React.useRef(null);
  const manualRef = React.useRef(false);
  const lastActiveRef = React.useRef(activeBucket);
  const initial = buckets.length
    ? buckets[Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0))]
    : null;
  const [selection, setSelection] = React.useState(() => ({
    year: initial && initial.year != null ? initial.year : null,
    month: initial && initial.month != null ? initial.month : null,
    day: initial && initial.day != null ? initial.day : null,
  }));
  const [scroll, setScroll] = React.useState(0);

  const markerBudget = height >= 4 ? 2 : 0;
  const windowSize = Math.max(1, height - markerBudget);
  const rows = buckets.filter((bucket) => {
    if (bucket.level === 0) return true;
    if (bucket.level === 1) return bucket.year === selection.year;
    if (bucket.level === 2) {
      return bucket.year === selection.year && bucket.month === selection.month;
    }
    return false;
  });
  const maxScroll = Math.max(0, rows.length - windowSize);
  const windowStart = Math.max(0, Math.min(maxScroll, Number(scroll) || 0));
  const actualWindow = Math.min(windowSize, Math.max(0, rows.length - windowStart));
  const windowItems = rows.slice(windowStart, windowStart + actualWindow);
  const hasAbove = markerBudget > 0 && windowStart > 0;
  const hasBelow = markerBudget > 0 && windowStart + actualWindow < rows.length;
  const bucketsKey = buckets.map((bucket) => bucket.key || `${bucket.level}:${bucket.label}:${bucket.index}`).join('\u001f');

  React.useEffect(() => {
    if (lastActiveRef.current !== activeBucket) {
      lastActiveRef.current = activeBucket;
      manualRef.current = false;
    }
    if (manualRef.current) return;
    const bucket = buckets[Math.max(0, Math.min(buckets.length - 1, Number(activeBucket) || 0))];
    if (!bucket) return;
    setSelection({
      year: bucket.year != null ? bucket.year : null,
      month: bucket.month != null ? bucket.month : null,
      day: bucket.day != null ? bucket.day : null,
    });
  }, [activeBucket, buckets.length, bucketsKey]);

  React.useEffect(() => {
    if (scroll > maxScroll) setScroll(maxScroll);
  }, [scroll, maxScroll]);

  React.useEffect(() => {
    if (!rows.length) return;
    const selectedIndex = rows.findIndex((bucket) => {
      if (bucket.level === 0) return bucket.year === selection.year;
      if (bucket.level === 1) return bucket.year === selection.year && bucket.month === selection.month;
      return bucket.year === selection.year && bucket.month === selection.month && bucket.day === selection.day;
    });
    if (selectedIndex < 0) return;
    if (selectedIndex < windowStart || selectedIndex >= windowStart + actualWindow) {
      setScroll(Math.max(0, Math.min(maxScroll, selectedIndex)));
    }
  }, [selection.year, selection.month, selection.day, rows.length, windowStart, actualWindow, maxScroll]);

  const rowsClick = windowItems.map((bucket, i) => ({
    key: bucket.key,
    start: (hasAbove ? 1 : 0) + i,
    rows: 1,
    bucket: windowStart + i,
  }));

  useClickArea(ref, {
    key: 'timeline',
    kind: 'timeline',
    registerClickArea,
    build: () => ({
      buckets: rows,
      rows: rowsClick,
      onJump: (rowIndex) => {
        manualRef.current = true;
        const bucket = rows[Math.max(0, Math.min(rows.length - 1, Number(rowIndex) || 0))];
        if (!bucket) return;
        setSelection({
          year: bucket.year != null ? bucket.year : null,
          month: bucket.level === 0 ? null : (bucket.month != null ? bucket.month : null),
          day: bucket.level === 2 && bucket.day != null ? bucket.day : null,
        });
        onJump(bucket.index);
      },
      onScroll: (delta) => {
        manualRef.current = true;
        setScroll((current) => Math.max(0, Math.min(maxScroll, current + delta)));
      },
    }),
    deps: [scroll, bucketsKey, rows.length, selection.year, selection.month, selection.day, actualWindow, maxScroll, onJump],
  });

  const marker = (glyph, key) => h(Text, {
    key, width: TIMELINE_WIDTH, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, glyph);

  return h(Box, { ref, width: TIMELINE_WIDTH, height, flexShrink: 0, flexDirection: 'column' },
    hasAbove ? marker('▲', 'timeline-above') : null,
    ...windowItems.map((bucket) => {
      const isYear = bucket.level === 0;
      const isMonth = bucket.level === 1;
      const selected = bucket.year === selection.year
        && (isYear ? true
          : isMonth ? bucket.month === selection.month
            : bucket.month === selection.month && bucket.day === selection.day);
      return h(Text, {
        key: bucket.key,
        width: TIMELINE_WIDTH,
        color: selected ? (isYear ? (t.primary || '#FFD700') : t.text) : t.muted,
        bold: selected,
        dimColor: !selected,
        wrap: 'truncate-end',
      }, `${timelinePrefix(bucket.level)}${bucket.label}`);
    }),
    hasBelow ? marker('▼', 'timeline-below') : null);
}
