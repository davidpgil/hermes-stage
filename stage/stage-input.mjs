/**
 * Keyboard input handler for the Stage root component.
 *
 * The hook owns the React state and the composer store; this module owns the
 * key-to-action mapping. The context object carries every value and callback
 * the handler needs.
 */
import { graphemeOffset, sliceGraphemes } from './text-utils.mjs';
import { graphemeLength } from './paste.mjs';

export function handleStageInput(input, key, ctx) {
  const {
    redraw,
    viewApproval,
    draft,
    view,
    room,
    skillsProfile,
    app,
    titleScreenOpen,
    setTitleScreenOpen,
    pendingTitleEnterRef,
    approvalSelRef,
    approvalAction,
    respondApproval,
    setApprovalSel,
    pickerOpen,
    pickerRows,
    setPickerIndex,
    setPickerOpen,
    setPickerMode,
    commitPicker,
    pickerIndex,
    slashOpen,
    slashChoices,
    setSlashIndex,
    slashIndexRef,
    acceptSlashItem,
    menuKind,
    setSlashOpen,
    tabCursor,
    lensKey,
    activateRailKey,
    viewportHeightRef,
    rows,
    scrollBy,
    panelScrollBy,
    cycleView,
    switchView,
    moveView,
    submit,
    isEnterKey,
    composerToken,
    isAtWord,
    isPathWord,
    sanitizeComposerInput,
    wordLeft,
    wordRight,
    lineNav,
    killToLineStart,
    killToLineEnd,
    closeCronDetail,
    leave,
    nudgeList,
    openListed,
  } = ctx;

  const ctrl = key.ctrl === true;
  const mod = ctrl || key.meta === true;
  const lower = String(input || '').toLowerCase();

  if (ctrl && lower === 'r') {
    if (redraw) redraw();
    return;
  }
  if (ctrl && input === 'c') {
    if (viewApproval) return;
    if (draft.text) {
      draft.clearPastes();
      draft.setText('', 0);
      return;
    }
    const busy = view !== 'stage'
      && /^(streaming|waiting|queued|stopping|connecting)/.test(String(room.statuses[view] || ''));
    if (busy && skillsProfile) {
      void room.interruptProfile(skillsProfile);
      return;
    }
    if (typeof leave === 'function') leave(130);
    else app.exit();
    return;
  }
  if (titleScreenOpen) {
    if (key.space || input === ' ') {
      if (room.online) setTitleScreenOpen(false);
      else pendingTitleEnterRef.current = true;
      return;
    }
    return;
  }
  if (ctrl && (input === 'j' || input === '\n')) { draft.insertText('\n'); return; }

  if (viewApproval) {
    const choices = viewApproval.choices && viewApproval.choices.length
      ? viewApproval.choices
      : ['once', 'deny'];
    const action = approvalAction(input, key, approvalSelRef.current, choices);
    if (action.kind === 'choose') {
      respondApproval(action.choice, viewApproval);
      return;
    }
    if (action.kind === 'move') {
      const next = Math.max(0, Math.min(choices.length - 1, approvalSelRef.current + action.delta));
      approvalSelRef.current = next;
      setApprovalSel(next);
      return;
    }
    return;
  }

  // Stock readline editing chords. Checked before the menus so they still work
  // while a completion menu is open.
  if (ctrl && lower === 'a') { draft.moveCursor(0); return; }
  if (ctrl && lower === 'e') { draft.moveCursor(graphemeLength(draft.text)); return; }
  if (ctrl && lower === 'u') {
    const result = killToLineStart(draft.text, draft.cursor);
    draft.setText(result.value, result.cursor, true);
    return;
  }
  if (ctrl && lower === 'k') {
    const result = killToLineEnd(draft.text, draft.cursor);
    draft.setText(result.value, result.cursor, true);
    return;
  }
  if (ctrl && lower === 'w') { draft.deleteBackward(true); return; }
  if (ctrl && lower === 'z') { draft.undo(); return; }
  if (ctrl && (lower === 'y' || (key.shift && lower === 'z'))) { draft.redo(); return; }
  if (ctrl && lower === 'p') { draft.togglePaste(); return; }
  if (ctrl && lower === 'd' && !draft.text) {
    if (typeof leave === 'function') leave(0);
    else app.exit();
    return;
  }
  if (key.meta && lower === 'b') { draft.moveCursor(wordLeft(draft.text, draft.cursor)); return; }
  if (key.meta && lower === 'f') { draft.moveCursor(wordRight(draft.text, draft.cursor)); return; }
  if (key.meta && lower === 'd') { draft.deleteForward(true); return; }
  if (key.home) { draft.moveCursor(0); return; }
  if (key.end) { draft.moveCursor(graphemeLength(draft.text)); return; }

  if (pickerOpen) {
    if (key.upArrow) {
      setPickerIndex((i) => (i - 1 + pickerRows.length) % pickerRows.length);
      return;
    }
    if (key.downArrow) {
      setPickerIndex((i) => (i + 1) % pickerRows.length);
      return;
    }
    if (key.escape) { setPickerOpen(false); setPickerMode(null); return; }
    if (key.return || key.tab) {
      commitPicker(pickerRows[pickerIndex]);
      return;
    }
    if (key.space || input === ' ') {
      commitPicker(pickerRows[pickerIndex]);
      return;
    }
    return;
  }

  if (slashOpen) {
    const choices = slashChoices();
    const count = choices.length;
    if (key.upArrow && count) {
      setSlashIndex((i) => (i - 1 + count) % count);
      return;
    }
    if (key.downArrow && count) {
      setSlashIndex((i) => (i + 1) % count);
      return;
    }
    if (key.escape) { setSlashOpen(false); return; }
    if (key.return || key.tab) {
      acceptSlashItem(choices[slashIndexRef.current]);
      return;
    }
    if (key.backspace || key.delete) {
      if (key.backspace) draft.deleteBackward();
      else draft.deleteForward();
      const next = draft.text;
      if (slashIndexRef.current !== 0) setSlashIndex(0);
      const nextToken = composerToken(next, draft.cursor);
      const kind = isAtWord(nextToken) ? 'at' : nextToken.startsWith('/') ? 'slash' : (isPathWord(nextToken) ? 'path' : '');
      if (kind !== 'at' && kind !== 'slash' && kind !== 'path') setSlashOpen(false);
      return;
    }
    if (input === ' ') {
      setSlashOpen(false);
      draft.insertText(' ');
      return;
    }
    if (!input || ctrl || key.meta || input.startsWith('\u001b')) return;
    const inserted = sanitizeComposerInput(input);
    if (!inserted) return;
    const base = draft.text;
    const cursor = draft.cursor;
    const baseOffset = graphemeOffset(base, cursor);
    const nextText = base.slice(0, baseOffset) + inserted + base.slice(baseOffset);
    draft.insertText(inserted);
    if (slashIndexRef.current !== 0) setSlashIndex(0);
    if (menuKind === 'at' || menuKind === 'path') {
      const nextQuery = composerToken(nextText, cursor + graphemeLength(inserted));
      if (!isAtWord(nextQuery) && !isPathWord(nextQuery)) setSlashOpen(false);
    } else if (!composerToken(nextText, cursor + graphemeLength(inserted)).startsWith('/')) {
      setSlashOpen(false);
    }
    return;
  }

  if (!draft.text.trim() && tabCursor !== lensKey(view) && isEnterKey(input, key)) {
    if (view === 'cron' || view === 'delegated-list' || view === 'history') {
      openListed?.();
      return;
    }
    activateRailKey(tabCursor);
    return;
  }
  if (view === 'history' || view === 'worker' || view === 'leaf' || view === 'delegated' || view === 'delegated-list' || view === 'cron') {
    const viewport = viewportHeightRef.current || Math.max(6, rows - 8);
    const step = Math.max(4, Math.floor(viewport / 2));
    if (key.pageUp) { panelScrollBy(-step); return; }
    if (key.pageDown) { panelScrollBy(step); return; }
    if (key.shift && key.upArrow) { panelScrollBy(-1); return; }
    if (key.shift && key.downArrow) { panelScrollBy(1); return; }
    if ((view === 'cron' || view === 'delegated-list' || view === 'history') && !key.shift) {
      if (key.upArrow) { nudgeList?.(-1); return; }
      if (key.downArrow) { nudgeList?.(1); return; }
      if (isEnterKey(input, key)) { openListed?.(); return; }
    }
  }
  if (key.pageUp) {
    const viewport = viewportHeightRef.current || Math.max(6, rows - 8);
    const step = Math.max(4, Math.floor(viewport / 2));
    scrollBy(step);
    return;
  }
  if (key.pageDown) {
    const viewport = viewportHeightRef.current || Math.max(6, rows - 8);
    const step = Math.max(4, Math.floor(viewport / 2));
    scrollBy(-step);
    return;
  }
  if (key.tab) { cycleView(key.shift ? -1 : 1); return; }
  if (key.escape) {
    if (view === 'cron' && typeof closeCronDetail === 'function' && closeCronDetail()) return;
    if (view !== 'stage') { switchView('stage'); return; }
    if (typeof leave === 'function') leave(0);
    else app.exit();
    return;
  }

  if (key.shift && key.upArrow) { scrollBy(1); return; }
  if (key.shift && key.downArrow) { scrollBy(-1); return; }

  if (key.leftArrow || key.rightArrow) {
    if (!draft.text) {
      moveView(key.leftArrow ? 'left' : 'right');
      return;
    }
    const base = draft.text;
    const cursor = draft.cursor;
    draft.moveCursor(key.leftArrow
      ? (mod ? wordLeft(base, cursor) : Math.max(0, cursor - 1))
      : (mod ? wordRight(base, cursor) : Math.min(graphemeLength(base), cursor + 1)));
    return;
  }
  if (key.upArrow || key.downArrow) {
    if (!draft.text) {
      moveView(key.upArrow ? 'up' : 'down');
      return;
    }
    const next = lineNav(draft.text, draft.cursor, key.upArrow ? -1 : 1);
    if (next !== null) draft.moveCursor(next);
    else draft.recallHistory(key.upArrow ? -1 : 1);
    return;
  }
  if (String(input).startsWith('\u001b')) return;

  if (isEnterKey(input, key)) {
    if (ctrl || key.meta || key.shift) { draft.insertText('\n'); return; }
    if (/\\$/.test(draft.text)) {
      const next = sliceGraphemes(draft.text, graphemeLength(draft.text) - 1) + '\n';
      draft.setText(next, graphemeLength(next), true);
      return;
    }
    submit();
    return;
  }
  if (key.backspace) { draft.deleteBackward(ctrl || key.meta); return; }
  if (key.delete) { draft.deleteForward(ctrl || key.meta); return; }
  if (!input || ctrl || key.meta) return;

  const value = sanitizeComposerInput(input);
  if (!value) return;
  const base = draft.text;
  const cursor = draft.cursor;
  const cursorOffset = graphemeOffset(base, cursor);
  const tokenStart = cursor === 0 || /\s/.test(base[cursorOffset - 1]);
  const q = value.split(/\s+/)[0] || '';
  const hasSpace = /\s/.test(value);

  if (value.startsWith('@') && tokenStart) {
    draft.setText(base.slice(0, cursorOffset) + value + base.slice(cursorOffset), cursor + graphemeLength(value), true);
    setSlashOpen(!hasSpace);
    setSlashIndex(0);
    return;
  }

  const nextToken = composerToken(base.slice(0, cursorOffset) + value, cursor + graphemeLength(value));
  if (isPathWord(nextToken)) {
    draft.setText(base.slice(0, cursorOffset) + value + base.slice(cursorOffset), cursor + graphemeLength(value), true);
    setSlashOpen(!hasSpace);
    setSlashIndex(0);
    return;
  }

  if (value.startsWith('/') && tokenStart && !base) {
    draft.setText(base.slice(0, cursorOffset) + value + base.slice(cursorOffset), cursor + graphemeLength(value), true);
    setSlashOpen(!hasSpace && !/^\/(stop|continue)$/i.test(q));
    setSlashIndex(0);
    return;
  }

  draft.insertText(value);
}
