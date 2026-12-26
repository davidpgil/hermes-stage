/**
 * Approval cards for the plugin-owned room.
 *
 * Owns the generation-bound prompt table projected from `session.resume` and
 * the canonical `approval.respond` payload. PluginRoom delegates to it.
 */
import { generationOf } from './room-protocol.mjs';

export class ApprovalStore {
  constructor({ rpc, notify = () => {} } = {}) {
    this.rpc = rpc;
    this.notify = notify;
    this.approvals = new Map();
  }

  reset() {
    this.approvals.clear();
  }

  /** Pending cards in the room-state shape. */
  pending() {
    return [...this.approvals.values()].map((a) => ({
      kind: 'approval',
      request_id: a.request_id,
      prompt_id: a.prompt_id,
      execution_generation: a.execution_generation,
      member_id: a.member.member_id,
      approval: {
        tool_name: a.tool_name,
        command: a.command,
        description: a.description,
        choices: a.choices,
      },
    }));
  }

  /**
   * Project the session's pending approval prompts into the room.
   *
   * `session.resume` returns `prompts`, the gateway's generation-bound prompt
   * table: each approval carries `prompt_id` and `execution_generation` — the
   * exact keys canonical `approval.respond` accepts.
   */
  sync(member, sessionId, snapshot) {
    const prompts = Array.isArray(snapshot && snapshot.prompts) ? snapshot.prompts : [];
    const seen = new Set();
    for (const prompt of prompts) {
      if (!prompt || prompt.kind !== 'approval') continue;
      const id = prompt.prompt_id;
      if (!id) continue;
      seen.add(id);
      this.approvals.set(id, {
        request_id: id,
        prompt_id: id,
        session_id: sessionId,
        profile: member.profile,
        member,
        execution_generation: generationOf(prompt.execution_generation),
        tool_name: prompt.tool_name || prompt.tool || '',
        command: prompt.command || prompt.description || '',
        description: prompt.description || '',
        choices: Array.isArray(prompt.choices) && prompt.choices.length ? prompt.choices : ['once', 'deny'],
      });
    }
    // A prompt the gateway no longer lists has settled; drop its stale card.
    for (const [id, approval] of this.approvals) {
      if (approval.session_id === sessionId && !seen.has(id)) this.approvals.delete(id);
    }
  }

  /** Drop every approval card bound to a session that is no longer running. */
  dropForSession(sessionId) {
    for (const [id, approval] of this.approvals) {
      if (approval.session_id === sessionId) this.approvals.delete(id);
    }
    this.notify();
  }

  async approve(action, choice) {
    const pending = action && typeof action === 'object' ? action : {};
    const id = pending.request_id || pending.prompt_id;
    const found = this.approvals.get(id);
    if (!found) throw new Error('approval is no longer pending');
    // Coerce again so a card built before the coercion, or a caller-supplied
    // card, still accepts a numeric string generation.
    const generation = generationOf(found.execution_generation);
    if (!Number.isFinite(generation)) {
      throw new Error('approval is missing its execution generation');
    }
    // The canonical contract is session_id, execution_generation, prompt_id and
    // choice. `profile` is an optional routing field used by named-profile
    // gateways; `request_id` is refused as an unknown key.
    await this.rpc('approval.respond', {
      session_id: found.session_id,
      profile: found.profile,
      execution_generation: generation,
      prompt_id: found.prompt_id,
      choice,
    });
    this.approvals.delete(found.request_id);
    this.notify();
    return { choice };
  }
}
