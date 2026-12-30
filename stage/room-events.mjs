/**
 * Apply gateway room events to the Stage transcript and status maps.
 *
 * The hook owns the React state; this module owns the event-to-operation
 * projection. The context object carries every ref and setter the projection
 * needs, so the function stays pure with respect to the hook's closure.
 */
export function applyRoomEvents(events, ctx) {
  const {
    seenRef,
    bootAtRef,
    lastActivityRef,
    cronSeenRef,
    memberFor,
    machineBubble,
    mentionsAny,
    markAwake,
    viewRef,
    setUnread,
    setNotifiedAt,
    setSkillsRevision,
    setLog,
    applyTurnStream,
    finalizeTurnBubble,
    turnBubbleId,
    extendThreadRef,
    normCron,
    pruneSet,
    setStatuses,
    setAllStatuses,
    setThinking,
    setTools,
    boundedRef,
    resolveUserTargets,
    membersRef,
    finalizedTurnsRef,
    pendingNotifyRef,
    statusesRef,
  } = ctx;

  const ops = [];
  const toolOps = [];
  const statusPatch = {};
  const thinkPatch = {};
  const notify = pendingNotifyRef && pendingNotifyRef.current ? pendingNotifyRef.current : new Set();
  if (pendingNotifyRef && !pendingNotifyRef.current) pendingNotifyRef.current = notify;
  const isArriving = (name) => {
    const raw = String(
      statusPatch[name]
      || (statusesRef && statusesRef.current && statusesRef.current[name])
      || '',
    );
    return raw.startsWith('streaming') || raw.startsWith('queued')
      || raw.startsWith('stopping') || raw.startsWith('waiting');
  };
  const raiseUnread = (name, at) => {
    setUnread((prev) => ({ ...prev, [name]: (prev[name] || 0) + 1 }));
    setNotifiedAt((prev) => ({ ...prev, [name]: at }));
  };
  const appendBubble = (bubble) => ops.push({ kind: 'append', bubble });
  for (const ev of events) {
    if (!ev || !ev.event_id || seenRef.current.has(ev.event_id)) continue;
    seenRef.current.add(ev.event_id);
    pruneSet(seenRef.current);
    const at = ev.created_at ? ev.created_at * 1000 : Date.now();
    if (at > bootAtRef.current && (ev.kind === 'message.user' || ev.kind === 'message.member')) {
      lastActivityRef.current = Date.now();
    }
    const payload = ev.payload || {};
    if (ev.kind === 'message.user') {
      const text = String(payload.text || '');
      const display = String(payload.display_text || text);
      const pastes = Array.isArray(payload.pastes) && payload.pastes.length
        ? payload.pastes.map((p) => ({ label: String(p.label), text: String(p.text) }))
        : null;
      const actor = ev.actor || {};
      const actorId = String(actor.id || '');
      const scheduled = actor.kind === 'user'
        && (actorId.startsWith('cron:') || actorId.startsWith('cron-notice:'));
      if (scheduled) {
        // A gateway-delivered cron post: a scheduler-authored message.user.
        // Render it as a machine row with the job tag, and remember the text so
        // the state.db feed does not mirror the same report twice.
        const job = String(actor.display_name || actorId.replace(/^cron(-notice)?:/, ''));
        const key = normCron(text);
        if (!cronSeenRef.current.has(key)) {
          cronSeenRef.current.add(key);
          pruneSet(cronSeenRef.current);
          appendBubble(machineBubble(`⚙ cron · ${job} · ${text}`, ev.event_id, at));
        }
        continue;
      }
      const targets = Array.isArray(payload.targets)
        ? payload.targets.filter((p) => typeof p === 'string' && p)
        : resolveUserTargets(text, [...membersRef.current.values()]);
      // Only new messages wake cold members; replaying the log must not.
      if (at > bootAtRef.current) {
        for (const m of membersRef.current.values()) {
          if (targets.includes(m.name)) markAwake(m.profile);
        }
      }
      appendBubble({
        id: `ev-${ev.event_id}`, speaker: 'You', color: 'gray', text: display,
        done: true, at, role: 'user', targets, queued: false, pastes,
      });
      continue;
    }
    if (ev.kind === 'message.member') {
      const m = memberFor(payload.member_id);
      if (!m) continue;
      const text = String(payload.text || '');
      const parts = Array.isArray(payload.parts) ? payload.parts : null;
      const structured = parts && parts.length;
      if (!text.trim() && !structured && payload.passed !== true) continue;
      const finalPayload = {
        ...payload,
        text,
        parts: structured ? parts : (text ? [{ kind: 'text', text }] : []),
      };
      if (payload.turn_id) {
        if (finalizedTurnsRef.current.has(payload.turn_id)) continue;
        finalizedTurnsRef.current.add(payload.turn_id);
        pruneSet(finalizedTurnsRef.current);
        ops.push({ kind: 'finalize', turnId: payload.turn_id, member: m, at, payload: finalPayload });
      } else {
        appendBubble({
          id: `ev-${ev.event_id}`, speaker: m.name, color: m.color, borderColor: m.borderColor,
          text: payload.passed ? '(pass)' : text, done: true, at, role: 'bot', icon: '',
          timestamps: m.timestamps,
          parts: finalPayload.parts, asksPeer: payload.asks_peer === true || mentionsAny(text, m.name),
          peerTargets: Array.isArray(payload.peer_targets) ? payload.peer_targets : [],
          peerNames: Array.isArray(payload.peer_names) ? payload.peer_names : [],
          interrupted: payload.interrupted === true,
          passed: payload.passed === true,
          auto: false,
        });
      }
      toolOps.push({ kind: 'clear', memberName: m.name });
      // A member reply that cites a peer pulls the peer into the thread
      // (cap GROUP_CAP), so the peer answers in the same shared transcript.
      const cited = Array.isArray(payload.peer_targets)
        ? payload.peer_targets.filter((p) => typeof p === 'string' && p)
        : [];
      if (cited.length) void extendThreadRef.current?.(cited);
      if (at > bootAtRef.current) markAwake(m.profile);
      // The text event can land while the transcript is still arriving.
      // Remember a finished non-pass reply and raise the blue mark only when
      // the turn settles. A row with no turn id is already complete.
      if (at > bootAtRef.current && payload.passed !== true && payload.interrupted !== true) {
        if (payload.turn_id) notify.add(m.name);
        else if (!isArriving(m.name)) raiseUnread(m.name, at);
      }
      continue;
    }
    if (ev.kind === 'review.summary') {
      const m = memberFor(payload.member_id);
      const text = String(payload.text || '').trim();
      if (!text) continue;
      appendBubble({
        id: `ev-${ev.event_id}`,
        speaker: m ? m.name : '',
        color: 'gray',
        text,
        done: true,
        at,
        role: 'bot',
        icon: '',
        auto: true,
        machine: true,
        parts: [{ kind: 'text', text }],
        asksPeer: false,
        tag: 'review',
      });
      if (m) {
        if (at > bootAtRef.current) {
          markAwake(m.profile);
        }
      }
      continue;
    }
    if (ev.kind === 'skills.changed') {
      setSkillsRevision((n) => n + 1);
      continue;
    }
    if (ev.kind === 'command.output') {
      const m = memberFor(payload.member_id);
      if (!m) continue;
      const text = String(payload.output || '').trim();
      const command = String(payload.command || '').trim();
      const tag = `⚡ /${command.split(/\s+/)[0] || 'command'}`;
      appendBubble({
        ...machineBubble(text || `✓ /${command} done`, ev.event_id, at),
        speaker: m.name,
        tag,
      });
      continue;
    }
    if (ev.kind === 'turn.stream') {
      const m = memberFor(payload.member_id);
      if (!m || payload.turn_id == null || !payload.type) continue;
      const streamPayload = payload.payload || payload;
      ops.push({
        kind: 'stream', turnId: payload.turn_id, member: m, at,
        type: payload.type, payload: streamPayload,
      });
      if (payload.type === 'tool.start') {
        toolOps.push({
          kind: 'start',
          memberName: m.name,
          tool: {
            name: streamPayload.name || 'tool',
            context: streamPayload.context || '',
            startedAt: at,
            started_at: at,
          },
        });
      } else if (payload.type === 'tool.complete') {
        toolOps.push({ kind: 'clear', memberName: m.name });
      }
      statusPatch[m.name] = 'streaming…';
      thinkPatch[m.name] = true;
      if (at > bootAtRef.current) markAwake(m.profile);
      continue;
    }
    if (ev.kind === 'turn.started') {
      const m = memberFor(payload.member_id);
      if (m) {
        statusPatch[m.name] = 'streaming…';
        thinkPatch[m.name] = true;
        notify.delete(m.name);
        if (at > bootAtRef.current) {
          markAwake(m.profile);
          setUnread((prev) => {
            if (!prev || !prev[m.name]) return prev;
            const next = { ...prev };
            delete next[m.name];
            return next;
          });
        }
        if (payload.turn_id != null) {
          ops.push({
            kind: 'stream', turnId: payload.turn_id, member: m, at,
            type: 'message.start', payload: {},
          });
        }
      }
      continue;
    }
    if (ev.kind === 'turn.settled') {
      const m = memberFor(payload.member_id);
      if (m) {
        const queued = payload.status === 'queued';
        statusPatch[m.name] = queued ? 'queued…' : 'ready';
        thinkPatch[m.name] = false;
        toolOps.push({ kind: 'clear', memberName: m.name });
        if (!queued && notify.has(m.name)) {
          notify.delete(m.name);
          if (at > bootAtRef.current) raiseUnread(m.name, at);
        }
      }
      continue;
    }
    if (ev.kind === 'turn.failed') {
      const m = memberFor(payload.member_id);
      if (payload.turn_id) { finalizedTurnsRef.current.add(payload.turn_id); pruneSet(finalizedTurnsRef.current); }
      if (payload.turn_id != null) ops.push({ kind: 'dropTurn', turnId: payload.turn_id });
      appendBubble({
        ...machineBubble(
          `⚠ ${m ? m.name : 'member'}: ${payload.error || 'turn failed'}${payload.retryable === true && m ? ' - click to retry' : ''}`,
          ev.event_id,
          at,
        ),
        retryProfile: payload.retryable === true && m ? m.profile : '',
      });
      if (m) { statusPatch[m.name] = 'error'; thinkPatch[m.name] = false; toolOps.push({ kind: 'clear', memberName: m.name }); notify.delete(m.name); }
      continue;
    }
    if (ev.kind === 'turn.cancelled') {
      const m = memberFor(payload.member_id);
      if (payload.turn_id) { finalizedTurnsRef.current.add(payload.turn_id); pruneSet(finalizedTurnsRef.current); }
      if (payload.turn_id != null) ops.push({ kind: 'dropTurn', turnId: payload.turn_id });
      appendBubble(machineBubble(`⏹ ${m ? m.name : 'member'}: cancelled — ${payload.reason || 'stopped'}; send the message again`, ev.event_id, at));
      if (m) { statusPatch[m.name] = 'ready'; thinkPatch[m.name] = false; toolOps.push({ kind: 'clear', memberName: m.name }); notify.delete(m.name); }
      continue;
    }
    if (ev.kind === 'turn.deferred') {
      const m = memberFor(payload.member_id);
      appendBubble(machineBubble(`⏸ ${m ? m.name : 'member'}: deferred — ${payload.reason || 'waiting'}`, ev.event_id, at));
      if (m) { statusPatch[m.name] = 'ready'; thinkPatch[m.name] = false; toolOps.push({ kind: 'clear', memberName: m.name }); notify.delete(m.name); }
      continue;
    }
    if (ev.kind === 'room.activity') {
      const status = String(payload.status || '');
      if (status === 'bounded') {
        boundedRef.current = payload.discussion_event_id || null;
        appendBubble(machineBubble(`⏸ room paused after ${payload.reason_code || 'the reply budget'} — /continue to resume`, ev.event_id, at));
      }
      continue;
    }
    if (ev.kind === 'member.unavailable') {
      const detail = payload.error || 'members could not be woken';
      const code = payload.reason_code ? ` (${payload.reason_code})` : '';
      appendBubble(machineBubble(`⚠ ${detail}${code}`, ev.event_id, at));
      continue;
    }
    if (ev.kind === 'room.stop_requested') {
      appendBubble(machineBubble('⏹ stop requested', ev.event_id, at));
    }
  }
  if (ops.length) {
    const paint = ops.every((op) => op.kind === 'stream'
      && (op.type === 'message.delta' || op.type === 'message.interim'));
    setLog((prev) => ops.reduce((log, op) => {
      if (op.kind === 'append') {
        if (log.some((b) => b.id === op.bubble.id)) return log;
        return [...log, op.bubble];
      }
      if (op.kind === 'stream') return applyTurnStream(log, op);
      if (op.kind === 'finalize') return finalizeTurnBubble(log, op);
      if (op.kind === 'dropTurn') {
        const id = turnBubbleId(op.turnId);
        if (!log.some((b) => b.id === id)) return log;
        return log.filter((b) => b.id !== id);
      }
      return log;
    }, prev), paint);
  }
  if (Object.keys(statusPatch).length) {
    setStatuses((prev) => {
      const same = Object.keys(statusPatch).every((key) => prev[key] === statusPatch[key]);
      return same ? prev : { ...prev, ...statusPatch };
    });
    if (setAllStatuses) {
      setAllStatuses((prev) => ({ ...prev, ...statusPatch }));
    }
  }
  if (Object.keys(thinkPatch).length) {
    setThinking((prev) => {
      const same = Object.keys(thinkPatch).every((key) => prev[key] === thinkPatch[key]);
      return same ? prev : { ...prev, ...thinkPatch };
    });
  }
  if (toolOps.length) {
    setTools((prev) => {
      const next = { ...prev };
      for (const op of toolOps) {
        if (op.kind === 'clear') {
          delete next[op.memberName];
          continue;
        }
        const current = next[op.memberName] && next[op.memberName].active
          ? next[op.memberName].active
          : {};
        next[op.memberName] = {
          active: { ...current, [op.tool.name]: op.tool },
        };
      }
      return next;
    });
  }
}
