/**
 * Member turn runner: per-profile serialization, admission binding, stream
 * frames, final text, fallback receipts, and peer citation.
 * Extracted verbatim from PluginRoom at v0.94.0.
 */
import {
  appendTextPart, appendReasoningPart, upsertToolPartInArray,
  hasToolPartInArray, finalBubbleText, ensureFinalText,
} from './turn-parts.mjs';
import { cleanInlineDiff, stripAnsi } from './text-utils.mjs';
import {
  generationOf, planMemberPrompt, citedPeers, now, sleep, norm, isPass, passFlavor,
  pickRuntimeFields, pickUsageFields,
} from './room-protocol.mjs';
import { addressFilterEnabled, BUSY_RETRY_MS, BUSY_MAX_WAIT_MS } from './stage-config.mjs';
import { retryRpc } from './rpc-retry.mjs';
import { headText } from './summary-chain.mjs';

function failSubmit(room, {
  turnId, member, disc, roundIndex, admission, error,
}) {
  if (admission && admission.tokens) room.refundTurn(admission.tokens, Date.now(), member && member.profile);
  room.active.delete(turnId);
  if (typeof room.rememberFailedSubmit === 'function') {
    room.rememberFailedSubmit(member, disc, roundIndex);
  }
  room._append('turn.failed', {
    turn_id: turnId,
    member_id: member.member_id,
    member_index: room.memberIndex(member),
    round_index: roundIndex,
    thread_id: disc.threadId,
    discussion_event_id: disc.eventId,
    error: String(error || 'turn failed'),
    retryable: true,
  });
  return false;
}

export function appendStream(room, row, type, payload) {
    room._append('turn.stream', {
      turn_id: row.turnId,
      member_id: row.member.member_id,
      member_index: room.memberIndex(row.member),
      discussion_event_id: row.discussion.eventId,
      round_index: row.roundIndex,
      type,
      payload,
    });
  }

  /**
   * Route one gateway session frame into the room's turn stream.
   *
   * The frame's admission_id is the binding: it names the exact prompt this turn
   * submitted, so a reply to another queued prompt on the same profile session
   * cannot be attributed to this one. The room log carries the frames; the
   * session itself stays the gateway's.
   */
export function handleEvent(room, params) {
    if (!params || typeof params !== 'object') return;
    if (params.type === 'session.info') {
      const member = room.sessionMembers.get(params.session_id);
      if (member) room._mergeRuntime(member.profile, pickRuntimeFields(params.payload || {}));
      return;
    }
    if (params.type === 'session.usage') {
      const member = room.sessionMembers.get(params.session_id);
      if (member) {
        const payload = params.payload || {};
        const usage = payload.usage && typeof payload.usage === 'object' ? payload.usage : payload;
        room._mergeRuntime(member.profile, { usage: pickUsageFields(usage) });
      }
      return;
    }
    if (params.type === 'review.summary') {
      const text = String((params.payload && params.payload.text) || '').trim();
      if (!text) return;
      const member = room.sessionMembers.get(params.session_id);
      room._append('review.summary', {
        text,
        member_id: member ? member.member_id : '',
        member_name: member ? member.display_name : '',
        session_id: params.session_id || '',
      }, { kind: 'gateway', id: 'review' });
      return;
    }
    if (params.type === 'skills.changed') {
      room.catalogCache?.clear();
      room.catalogInflight?.clear();
      room._append('skills.changed', {}, { kind: 'gateway', id: 'skills' });
      return;
    }
    const payload = params.payload || {};
    const admissionId = String(params.admission_id || payload.admission_id || '');
    const row = admissionId ? room.byAdmission.get(admissionId) : null;
    if (!row) {
      // A frame can race the prompt.submit reply; keep it until the receipt
      // names its admission, then replay it in order.
      if (room.pendingFrames.length < 200) room.pendingFrames.push(params);
      return;
    }
    if (row.done || row.cancelled) return;
    const type = String(params.type || '');
    if (type === 'message.start') {
      row.streamed = true;
      row.queued = false;
      row.progressAt = Date.now();
      appendStream(room, row, 'message.start', {});
      return;
    }
    if (type === 'reasoning.delta') {
      row.streamed = true;
      row.progressAt = Date.now();
      if (room.profileShowsReasoning(row.member.profile)) {
        row.parts = appendReasoningPart(row.parts, payload.text);
        appendStream(room, row, type, { text: payload.text });
      }
      return;
    }
    if (type === 'message.delta' || type === 'message.interim') {
      row.streamed = true;
      row.progressAt = Date.now();
      if (payload.text != null) row.parts = appendTextPart(row.parts, payload.text);
      appendStream(room, row, type, { text: payload.text });
      return;
    }
    if (type === 'tool.start') {
      row.streamed = true;
      row.progressAt = Date.now();
      const tool = {
        tool_id: payload.tool_id || payload.tool_call_id || payload.id || '',
        name: payload.name || 'tool',
        context: stripAnsi(payload.context || ''),
        labels: Array.isArray(payload.labels) ? payload.labels : undefined,
        started_at: Date.now(),
        status: 'active',
      };
      row.parts = upsertToolPartInArray(row.parts, tool);
      row.currentTool = tool.name;
      row.status = 'running';
      appendStream(room, row, type, payload);
      return;
    }
    if (type === 'tool.complete') {
      row.streamed = true;
      row.progressAt = Date.now();
      const tool = {
        tool_id: payload.tool_id || payload.tool_call_id || payload.id || '',
        name: payload.name || 'tool',
        context: stripAnsi(payload.context || ''),
        labels: Array.isArray(payload.labels) ? payload.labels : undefined,
        duration_s: Number.isFinite(Number(payload.duration_s)) ? Number(payload.duration_s) : undefined,
        summary: stripAnsi(payload.result_text || payload.result || payload.summary || ''),
        status: payload.is_error ? 'error' : 'done',
        diff: payload.inline_diff ? cleanInlineDiff(payload.inline_diff) || undefined : undefined,
      };
      row.parts = upsertToolPartInArray(row.parts, tool);
      if (row.currentTool === tool.name) row.currentTool = '';
      appendStream(room, row, type, payload);
      return;
    }
    if (type === 'message.complete') {
      finalizeRow(room, row, payload);
    }
  }

export function finalizeRow(room, row, payload) {
    if (!row || row.done) return;
    const data = payload || {};
    const status = String(data.status || '');
    if (!Array.isArray(row.parts)) row.parts = [];
    if (!row.parts.some((part) => part.kind === 'reasoning')
        && room.profileShowsReasoning(row.member.profile)
        && typeof data.reasoning === 'string' && data.reasoning.trim()) {
      row.parts = appendReasoningPart(row.parts, data.reasoning);
      appendStream(room, row, 'reasoning.delta', { text: data.reasoning });
    }
    const explicit = data.text != null ? data.text : data.content;
    row.parts = ensureFinalText(row.parts, explicit);
    const text = finalBubbleText(row.parts, explicit);
    if (status === 'error') {
      row.error = data.warning || data.failure_reason
        || (data.error_surface && data.error_surface.message) || 'turn failed';
      row.done = true;
      return;
    }
    if (status === 'interrupted' && !text) {
      row.error = data.warning || 'turn interrupted';
      row.done = true;
      return;
    }
    const passed = text ? isPass(text) : !hasToolPartInArray(row.parts);
    row.passed = passed;
    row.text = passed ? passFlavor({ parts: row.parts, passAck: row.member && row.member.passAck }) : text;
    row.interrupted = status === 'interrupted';
    row.outcome = data.outcome;
    row.done = true;
  }

export function runMember(room, disc, member, roundIndex, options = {}) {
    // One member turn at a time per profile. This keeps a slash skill turn, a
    // room round, and a redirected prompt from racing the same hidden session.
    const prev = room.turnChains.get(member.profile) || Promise.resolve();
    const next = prev.then(() => runMemberNow(room, disc, member, roundIndex, options));
    room.turnChains.set(member.profile, next.catch(() => {}));
    return next;
  }

export async function runMemberNow(room, disc, member, roundIndex, { promptOverride = null, noPeers = false, fanOut = 0 } = {}) {
    if (!disc || disc.cancelled) return false;
    const turnId = room.turnIdFor(member, disc, roundIndex);
    // Plan the prompt before the pending bubble so the plugin's own
    // backpressure (wake rate limit, hourly token budget) can defer the turn
    // without leaving a pending bubble behind.
    const addressedOnly = addressFilterEnabled();
    const catchup = promptOverride ? null : room.memberCatchup(member, { addressedOnly });
    const summaryHead = headText(room.summaryHead);
    const planned = catchup ? planMemberPrompt({
      roomName: room.name,
      member,
      members: room.members,
      recent: catchup.entries,
      roundIndex,
      addressedOnly,
      excludedRounds: catchup.excludedRounds || [],
      summaryHead,
      coordinator: room.coordinator || '',
      roomId: room.roomId || '',
    }) : null;
    const prompt = promptOverride || planned.text;
    const included = planned && Array.isArray(planned.included) ? planned.included : [];
    const lastIncluded = included.length ? included[included.length - 1].seq : null;
    // Delivery id: the same delivery (profile, discussion, round) reuses the same
    // submission_id, so the gateway's idempotency key dedupes a retry instead of
    // re-injecting or double-advancing. The cursor position is not part of the
    // key: new dialogue between a failure and its retry must not change it.
    const deliveryId = `delivery:${member.profile}:${disc.eventId}:${roundIndex}`;
    let admission = room.admitTurn(member, prompt);
    if (!admission.ok && admission.reason === 'speak_cap') {
      const deadline = Date.now() + BUSY_MAX_WAIT_MS;
      while (!admission.ok && admission.reason === 'speak_cap' && Date.now() < deadline) {
        await sleep(BUSY_RETRY_MS);
        admission = room.admitTurn(member, prompt);
      }
    }
    if (!admission.ok) {
      room._append('turn.deferred', {
        turn_id: turnId,
        member_id: member.member_id,
        member_index: room.memberIndex(member),
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        reason: admission.reason,
      });
      return false;
    }
    if (room.speakCap) room.speakCap.begin();
    let speakOk = null;
    try {
    const row = {
      turnId, member, sessionId: null, status: 'running', startedAt: now(), cancelled: false,
      roundIndex, discussion: disc, parts: [], admissionId: null, generation: null,
      done: false, passed: false, text: '', error: null, interrupted: false,
      streamed: false, progressAt: Date.now(), currentTool: '',
    };
    room.active.set(turnId, row);
    // Emit the pending bubble before session create/resume. A cold session can
    // take minutes; the member bubble must appear with dots at send time.
    room._append('turn.started', {
      turn_id: turnId,
      member_id: member.member_id,
      member_index: room.memberIndex(member),
      round_index: roundIndex,
      thread_id: disc.threadId,
      discussion_event_id: disc.eventId,
    });

    let sessionId;
    try {
      sessionId = await retryRpc(() => room.ensureSession(member), { attempts: 4, delayMs: 1000 });
    } catch (err) {
      speakOk = false;
      return failSubmit(room, {
        turnId, member, disc, roundIndex, admission,
        error: `could not create session — ${err.message}`,
      });
    }
    row.sessionId = sessionId;
    if (row.cancelled) {
      room.refundTurn(admission.tokens, Date.now(), member.profile);
      room.active.delete(turnId);
      room._append('turn.cancelled', {
        turn_id: turnId,
        member_id: member.member_id,
        member_index: room.memberIndex(member),
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        reason: 'member turn cancelled',
      });
      return false;
    }

    let opening;
    try {
      opening = await retryRpc(() => room.resume(member, sessionId), { attempts: 4, delayMs: 1000 });
    } catch (err) {
      speakOk = false;
      return failSubmit(room, {
        turnId, member, disc, roundIndex, admission,
        error: `could not resume session — ${err.message}`,
      });
    }
    if (row.cancelled) {
      room.refundTurn(admission.tokens, Date.now(), member.profile);
      room.active.delete(turnId);
      room._append('turn.cancelled', {
        turn_id: turnId,
        member_id: member.member_id,
        member_index: room.memberIndex(member),
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        reason: 'member turn cancelled',
      });
      return false;
    }
    const baseline = Array.isArray(opening.messages) ? opening.messages.length : 0;
    room.syncApprovals(member, sessionId, opening);

    let receipt = null;
    try {
      receipt = await retryRpc(() => room.rpc('prompt.submit', {
        session_id: sessionId,
        submission_id: deliveryId,
        text: prompt,
        profile: member.profile,
      }), { attempts: 4, delayMs: 1000 });
    } catch (err) {
      speakOk = false;
      return failSubmit(room, {
        turnId, member, disc, roundIndex, admission,
        error: `prompt failed: ${err.message}`,
      });
    }

    row.admissionId = receipt && (receipt.admission_id || receipt.admissionId) || null;
    row.generation = receipt && (receipt.execution_generation ?? receipt.executionGeneration) || null;
    row.queued = receipt && receipt.status === 'queued';
    row.status = row.queued ? 'queued' : 'running';
    if (lastIncluded != null) room.advanceMemberCursor(member.profile, lastIncluded);
    // Prompt-size ledger: observability only, recorded after the submit receipt
    // so it counts prompts the gateway actually accepted. A slash/skill override
    // has no planned breakdown; its whole body is the volatile delta.
    room.recordPromptSize({
      profile: member.profile,
      room: room.name,
      round: roundIndex + 1,
      parts: planned && planned.parts ? planned.parts : { header: 0, summary: 0, delta: prompt.length },
      eventsDelivered: included.length,
      eventsSkipped: (planned && Number.isFinite(planned.omitted) ? planned.omitted : 0)
        + (catchup && Number.isFinite(catchup.skipped) ? catchup.skipped : 0),
      fanOut,
    });
    if (row.admissionId) {
      room.byAdmission.set(row.admissionId, row);
      const pending = room.pendingFrames.filter((frame) => (
        frame && frame.session_id === sessionId
        && (!frame.admission_id || frame.admission_id === row.admissionId)
      ));
      room.pendingFrames = room.pendingFrames.filter((frame) => !pending.includes(frame));
      for (const frame of pending) handleEvent(room, frame);
    }
    room._append('turn.admitted', {
      turn_id: turnId,
      member_id: member.member_id,
      discussion_event_id: disc.eventId,
      round_index: roundIndex,
      admission_id: row.admissionId,
      execution_generation: row.generation,
      queued: row.queued === true,
    });

    const deadline = Date.now() + room.turnTimeoutMs;
    let lastPoll = 0;
    while (!row.done) {
      if (row.cancelled) {
        room.active.delete(turnId);
        if (row.admissionId) room.byAdmission.delete(row.admissionId);
        room.dropApprovalsForSession(sessionId);
        room._append('turn.cancelled', {
          turn_id: turnId,
          member_id: member.member_id,
          member_index: room.memberIndex(member),
          round_index: roundIndex,
          thread_id: disc.threadId,
          discussion_event_id: disc.eventId,
          reason: 'member turn cancelled',
        });
        return false;
      }
      if (Date.now() >= deadline) {
        row.error = `turn timed out after ${Math.round(room.turnTimeoutMs / 60000)} min`;
        if (!Number.isFinite(generationOf(row.generation))) {
          try {
            const snap = await room.resume(member, sessionId);
            const gen = snap && (snap.execution_generation ?? snap.executionGeneration);
            if (Number.isFinite(generationOf(gen))) row.generation = gen;
          } catch { /* interrupt without generation is still attempted */ }
        }
        const generation = generationOf(row.generation);
        const interruptParams = { session_id: sessionId, profile: member.profile };
        if (Number.isFinite(generation)) interruptParams.execution_generation = generation;
        try {
          await room.rpc('session.interrupt', interruptParams);
        } catch {
          // the turn may already be gone
        }
        break;
      }

      if (Date.now() - lastPoll >= room.pollMs) {
        lastPoll = Date.now();
        let snapshot = null;
        try {
          snapshot = await room.resume(member, sessionId);
        } catch {
          // transient resume failure: retry on the next poll
        }
        if (snapshot) {
          room.syncApprovals(member, sessionId, snapshot);
          const waiting = [...room.approvals.values()].some((a) => a.session_id === sessionId);
          if (!row.done) {
            row.status = waiting ? 'waiting approval' : (row.queued ? 'queued' : 'running');
          }
          // A gateway without the event stream (or a lost subscription) still
          // yields the reply from history. Only one active row per session is
          // allowed to use this fallback: when several prompts are queued on one
          // session, every resume returns the same latest assistant row and would
          // otherwise be copied into every queued turn (the repeated-reply bug).
          if (!row.done && !row.streamed && Array.isArray(snapshot.messages)) {
            const otherActive = [...room.active.values()].some(
              (other) => other !== row && other.sessionId === sessionId && !other.done,
            );
            if (!otherActive) {
              const newMessages = snapshot.messages.slice(baseline);
              const assistant = [...newMessages].reverse()
                .find((m) => m.role === 'assistant' && norm(m.content));
              if (assistant && newMessages.some((m) => m.role === 'user')) {
                finalizeRow(room, row, { text: norm(assistant.content), status: 'complete' });
              }
            }
          }
        }
        if (!row.done && row.admissionId) {
          try {
            const current = await room.rpc('prompt.receipt', {
              session_id: sessionId,
              profile: member.profile,
              admission_id: row.admissionId,
              include_result: true,
            });
            if (current && current.status === 'terminal') {
              const result = current.result || {};
              const finalText = (result.result && result.result.final_response)
                ?? result.final_response ?? '';
              const outcome = String(current.outcome || '');
              let status = 'complete';
              if (outcome === 'cancelled' || outcome === 'interrupted') status = 'interrupted';
              else if (outcome === 'failed' || outcome === 'error') status = 'error';
              finalizeRow(room, row, {
                text: finalText,
                status,
                outcome,
              });
            }
          } catch {
            // receipt is a fallback; the stream is the primary path
          }
        }
      }
      await sleep(room.tickMs);
    }

    room.active.delete(turnId);
    if (row.admissionId) room.byAdmission.delete(row.admissionId);
    if (row.error) {
      speakOk = false;
      room.dropApprovalsForSession(sessionId);
      room._append('turn.failed', {
        turn_id: turnId,
        member_id: member.member_id,
        member_index: room.memberIndex(member),
        round_index: roundIndex,
        thread_id: disc.threadId,
        discussion_event_id: disc.eventId,
        error: row.error,
      });
      return false;
    }

    const passed = row.passed === true;
    const text = row.text || '';
    const cited = (passed || noPeers || row.interrupted) ? []
      : citedPeers(text, room.members, disc.heard, member.profile);
    if (!passed) {
      disc.heard.add(member.profile);
      disc.messages += 1;
      disc.recent.push({ speaker: member.handle || member.profile, text });
      for (const p of cited) disc.cited.add(p);
    }
    const taskId = `task-${room.seq}`;
    room._append('message.member', {
      turn_id: turnId,
      discussion_event_id: disc.eventId,
      member_id: member.member_id,
      member_index: room.memberIndex(member),
      round_index: roundIndex,
      task_id: taskId,
      text,
      parts: row.parts,
      passed,
      interrupted: row.interrupted === true,
      thread_id: disc.threadId,
      peer_targets: cited,
      peer_names: cited.map((p) => room.members.find((m) => m.profile === p)?.display_name || p),
      asks_peer: cited.length > 0,
    });

    // The turn is over: re-read the prompt table so settled approvals do not linger
    // as a stale card (the poll loop runs only while the turn is live).
    try {
      const finalSnapshot = await room.resume(member, sessionId);
      room.syncApprovals(member, sessionId, finalSnapshot);
    } catch {
      // the session may already be gone; its approvals are dropped below
    }
    room.dropApprovalsForSession(sessionId);
    room._append('turn.settled', {
      turn_id: turnId,
      discussion_event_id: disc.eventId,
      member_id: member.member_id,
      member_index: room.memberIndex(member),
      round_index: roundIndex,
      task_id: taskId,
      passed,
      message_event_id: null,
      thread_id: disc.threadId,
      seen_through_seq: room.seq,
    });
    speakOk = true;
    return !passed;
    } finally {
      if (room.speakCap) room.speakCap.end(speakOk);
    }
  }
