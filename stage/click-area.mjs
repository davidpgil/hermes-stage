/** Shared hit-area measurement for Ink components. */
import React from 'react';
import { useBoxMetrics, measureElement } from 'ink';

export function useClickArea(ref, {
  key, kind, registerClickArea, build = () => ({}), deps = [], offset = 0, padX = 0, padY = 0,
}) {
  const metrics = useBoxMetrics(ref);
  React.useEffect(() => {
    if (!registerClickArea) return undefined;
    const node = ref.current;
    if (!node) {
      registerClickArea(key, null);
      return undefined;
    }
    const box = measureElement(node);
    if (!box.width || !box.height) {
      registerClickArea(key, null);
      return undefined;
    }
    registerClickArea(key, {
      kind,
      left: box.x - padX,
      top: box.y + offset - padY,
      width: box.width + padX * 2,
      height: box.height + padY * 2,
      ...build(box),
    });
    return () => registerClickArea(key, null);
  }, [registerClickArea, key, kind, offset, padX, padY, metrics.x, metrics.y, metrics.width, metrics.height, metrics.hasMeasured, ...deps]);
  return metrics;
}
