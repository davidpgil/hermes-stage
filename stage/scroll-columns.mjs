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
  const markerBudget = height >= 4 ? 2 : 0;
  const windowSize = Math.max(1, height - markerBudget);
  const scrollMode = buckets.length > windowSize;
  const maxScroll = Math.max(0, scrollMode ? buckets.length - 1 : 0);
  const actualWindow = buckets.length
    ? Math.max(0, Math.min(windowSize, buckets.length - scroll))
    : 0;
  const manualRef = React.useRef(false);

  React.useEffect(() => {
    // The initial window follows the transcript. Once the user clicks a bucket
    // or wheels the rail, the rail stays put so its columns do not jump.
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
    setScroll(Math.max(0, Math.min(maxScroll, anchor)));
  }, [scrollMode, actualWindow, activeBucket, buckets.length, scroll, maxScroll]);

  const hasAbove = markerBudget > 0 && scrollMode && scroll > 0;
  const hasBelow = markerBudget > 0 && scrollMode && scroll + actualWindow < buckets.length;
  const windowItems = buckets.slice(scroll, scroll + actualWindow);
  const rows = [];
  let y = 0;
  if (hasAbove) { rows.push({ key: 'above', start: 0, rows: 1 }); y = 1; }
  for (let i = 0; i < windowItems.length; i += 1) {
    rows.push({ key: windowItems[i].key, start: y, rows: 1, bucket: scroll + i });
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
      onJump: (index) => {
        manualRef.current = true;
        onJump(index);
      },
      onScroll: (delta) => {
        manualRef.current = true;
        setScroll((current) => Math.max(0, Math.min(maxScroll, current + delta)));
      },
    }),
    deps: [scroll, bucketsKey, rows.length, actualWindow, maxScroll, onJump],
  });

  const marker = (glyph, count, key) => h(Text, {
    key, width: TIMELINE_WIDTH, color: t.muted, dimColor: true, wrap: 'truncate-end',
  }, `${glyph} ${count}`);

  return h(Box, { ref, width: TIMELINE_WIDTH, height, flexShrink: 0, flexDirection: 'column' },
    hasAbove ? marker('▲', scroll, 'timeline-above') : null,
    ...windowItems.map((bucket, i) => h(Text, {
      key: bucket.key,
      width: TIMELINE_WIDTH,
      color: bucket.level === 0 ? (t.primary || '#FFD700') : bucket.level === 1 ? t.text : t.muted,
      bold: bucket.level === 0,
      dimColor: bucket.level >= 2,
      wrap: 'truncate-end',
    }, `${timelinePrefix(bucket.level)}${bucket.label}`)),
    hasBelow ? marker('▼', buckets.length - scroll - actualWindow, 'timeline-below') : null);
}

