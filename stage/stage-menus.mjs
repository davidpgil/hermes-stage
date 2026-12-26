/**
 * Self-contained composer menus for the Stage root component.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { readableColor } from './text-utils.mjs';
import { scrollbarLines } from './transcript-model.mjs';

const h = React.createElement;

export function PickerMenu({ items, offset, index, width, hasScrollbar, rows, focusName, t }) {
  if (!items.length) return null;
  return h(Box, {
    alignSelf: 'flex-start',
    backgroundColor: t.completionBg,
    flexDirection: 'row',
    width,
  },
    h(Box, { flexDirection: 'column', flexGrow: 1 },
      ...items.map((option, i) => {
        const idx = offset + i;
        const selected = idx === index;
        if (option.isBack) {
          return h(Box, {
            key: option.profile,
            backgroundColor: selected ? t.completionCurrentBg : undefined,
            width: '100%',
          },
            h(Text, {
              color: selected ? t.primary : t.muted,
              bold: selected,
              wrap: 'truncate-end',
            }, `${selected ? '▸ ' : '  '}‹ Back`));
        }
        const current = option.name === focusName;
        const sleeping = !option.isBack && !option.connected;
        const prefix = selected ? '▸ ' : current ? '• ' : '  ';
        return h(Box, {
          key: option.profile,
          backgroundColor: selected ? t.completionCurrentBg : undefined,
          width: '100%',
        },
          h(Text, {
            color: sleeping ? readableColor(t.text, selected ? t.completionCurrentBg : t.completionBg) : selected ? t.primary : current ? t.accent : t.text,
            bold: selected && !sleeping,
            dimColor: false,
            wrap: 'truncate-end',
          }, `${prefix}${idx + 1}. ${option.name}`));
      })),
    hasScrollbar ? h(Box, {
      backgroundColor: t.completionBg,
      flexDirection: 'column',
      width: 1,
    },
      ...scrollbarLines(offset, rows.length, items.length).map((ch, i) =>
        h(Text, { key: i, color: ch === '┃' ? t.primary : t.muted }, ch))) : null);
}
