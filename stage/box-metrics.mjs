/**
 * Screen-space measurement for Ink boxes.
 *
 * Ink's layout coordinates do not include an ancestor's contentOffsetX/Y; the
 * renderer subtracts those offsets when it paints children. A direct stdout
 * writer that positions by layout coordinates must subtract them too, or a
 * scrolled transcript paints its streaming line on the composer or status row.
 * The same walk collects the ancestor clip rectangle so a direct write can stay
 * inside an overflow-hidden viewport.
 */

// Yoga Edge enum values (Left, Top, Right, Bottom).
const EDGE_LEFT = 0;
const EDGE_TOP = 1;
const EDGE_RIGHT = 2;
const EDGE_BOTTOM = 3;

function normalizeOffset(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0;
}

export function measureBox(node) {
  const yogaNode = node && node.yogaNode;
  if (!yogaNode) return null;
  let x = yogaNode.getComputedLeft();
  let y = yogaNode.getComputedTop();
  let current = node.parentNode;
  while (current) {
    if (current.yogaNode) {
      x += current.yogaNode.getComputedLeft();
      y += current.yogaNode.getComputedTop();
      const style = current.style || {};
      x -= normalizeOffset(style.contentOffsetX);
      y -= normalizeOffset(style.contentOffsetY);
    }
    current = current.parentNode;
  }
  return {
    x,
    y,
    width: yogaNode.getComputedWidth(),
    height: yogaNode.getComputedHeight(),
  };
}

export function clipBounds(node) {
  let x1 = -Infinity;
  let x2 = Infinity;
  let y1 = -Infinity;
  let y2 = Infinity;
  let current = node && node.parentNode;
  while (current) {
    if (current.yogaNode) {
      const style = current.style || {};
      const clipX = (style.overflowX ?? style.overflow) === 'hidden';
      const clipY = (style.overflowY ?? style.overflow) === 'hidden';
      if (clipX || clipY) {
        const box = measureBox(current);
        if (clipX) {
          x1 = Math.max(x1, box.x + current.yogaNode.getComputedBorder(EDGE_LEFT));
          x2 = Math.min(x2, box.x + box.width - current.yogaNode.getComputedBorder(EDGE_RIGHT));
        }
        if (clipY) {
          y1 = Math.max(y1, box.y + current.yogaNode.getComputedBorder(EDGE_TOP));
          y2 = Math.min(y2, box.y + box.height - current.yogaNode.getComputedBorder(EDGE_BOTTOM));
        }
      }
    }
    current = current.parentNode;
  }
  return { x1, x2, y1, y2 };
}
