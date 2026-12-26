/**
 * Self-contained layout panels for the Stage root component.
 */
import React from 'react';
import { Box, Text } from 'ink';

const h = React.createElement;

export function ApprovalSpacer({ rows, width }) {
  if (rows <= 0) return null;
  return h(Box, {
    key: 'approval-center-spacer',
    height: rows,
    flexShrink: 0,
    flexDirection: 'column',
  },
    ...Array.from({ length: rows }, (_, i) =>
      h(Text, { key: i }, '\u00A0'.repeat(Math.max(1, width)))));
}

export function TranscriptFiller({ rows, width }) {
  if (rows <= 0) return null;
  return h(Box, { key: 'transcript-filler', flexDirection: 'column', flexShrink: 0 },
    ...Array.from({ length: rows }, (_, i) =>
      h(Text, { key: i, wrap: 'truncate-end' }, '\u00A0'.repeat(Math.max(1, width)))));
}
