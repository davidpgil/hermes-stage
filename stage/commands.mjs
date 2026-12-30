/** Composer command catalogs for Hermes Stage. */
import { graphemeOffset, graphemeIndex } from './text-utils.mjs';

export const AT_COMMANDS = [
  { display: '@mention', text: '@mention', meta: 'One-time message to a profile', stage: true },
  { display: '@focus', text: '@focus', meta: 'Switch the focused profile', stage: true },
  { display: '@diff', text: '@diff', meta: 'Git working tree diff' },
  { display: '@staged', text: '@staged', meta: 'Git staged diff' },
  { display: '@file:', text: '@file:', meta: 'Attach a file' },
  { display: '@folder:', text: '@folder:', meta: 'Attach a folder' },
  { display: '@git:', text: '@git:', meta: 'Git log with diffs (e.g. @git:5)' },
  { display: '@url:', text: '@url:', meta: 'Fetch web content' },
  { display: '@session:', text: '@session:', meta: 'Reference a session' },
];

export const AT_BACK = { display: '‹ Back', text: 'back', meta: 'Close menu', isBack: true };

/** Current whitespace-delimited token ending at the cursor. */
export function composerToken(text, cursor) {
  const raw = String(text || '');
  const cut = cursor == null ? raw.length : graphemeOffset(raw, cursor);
  const head = raw.slice(0, cut);
  const match = head.match(/(\S+)$/);
  return match ? match[1] : '';
}

export function isAtWord(word) {
  return String(word || '').startsWith('@');
}

/** Path-like tokens the stock composer completes (not a leading `/` slash command). */
export function isPathWord(word) {
  const value = String(word || '');
  if (!value || value.startsWith('@')) return false;
  if (value === '/') return false;
  return /^(?:\.\.?\/|~\/|\/|[A-Za-z]:[\\/]|[^"'`\s]+\/)/.test(value);
}

export function staticAtItems(query) {
  const q = String(query || '@');
  return AT_COMMANDS.filter((item) => item.display.startsWith(q));
}

export function mergeAtItems(query, gatewayItems) {
  const local = staticAtItems(query).map((item) => ({
    display: item.display,
    text: item.text,
    meta: item.meta,
    kind: 'at',
    isBack: false,
  }));
  const seen = new Set(local.map((item) => item.text));
  const extra = [];
  for (const item of Array.isArray(gatewayItems) ? gatewayItems : []) {
    const text = String(item && (item.text || item.display) || '');
    if (!text || seen.has(text)) continue;
    seen.add(text);
    extra.push({
      display: String(item.display || text),
      text,
      meta: String(item.meta || ''),
      kind: 'at',
      isBack: false,
    });
  }
  return [...local, ...extra, AT_BACK];
}

export function replaceComposerToken(text, cursor, replacement) {
  const raw = String(text || '');
  const cut = cursor == null ? raw.length : graphemeOffset(raw, cursor);
  const head = raw.slice(0, cut);
  const tail = raw.slice(cut);
  const match = head.match(/^(.*?)(\S+)$/s);
  if (!match) {
    const next = `${replacement}${tail}`;
    return { text: next, cursor: graphemeIndex(next, String(replacement).length) };
  }
  const rest = tail.match(/^\S+/);
  const leftover = rest ? tail.slice(rest[0].length) : tail;
  const next = `${match[1]}${replacement}${leftover}`;
  return { text: next, cursor: graphemeIndex(next, match[1].length + String(replacement).length) };
}

/** Stage-only slash commands the gateway registry does not own. */
export const STAGE_SLASH_COMMANDS = [
  { text: '/queue', meta: 'Queue a prompt for the next turn', kind: 'local' },
  { text: '/statusbar', meta: 'Toggle the data row [on|off|top|bottom]', kind: 'local' },
  { text: '/quit', meta: 'Exit Stage', kind: 'local' },
  { text: '/exit', meta: 'Exit Stage', kind: 'local' },
  { text: '/stop', meta: 'Interrupt the focused profile', kind: 'local' },
  { text: '/stage swarm', meta: 'Offer: named workers on the board, coordinator synthesizes', kind: 'local' },
  { text: '/stage rooms', meta: 'List rooms; /stage rooms <id> switches room', kind: 'local' },
  { text: '/board comment', meta: 'Ask the coordinator to comment on a card', kind: 'local' },
];

/** Registry commands the Stage client runs itself; the gateway's slash.exec refuses them. */
export const STAGE_CLIENT_COMMANDS = new Set(['/paste', '/image', '/copy']);

/** slash_exec:false registry commands Stage still runs (RPCs or command.dispatch). */
export const STAGE_GATEWAY_COMMANDS = new Set([
  ...STAGE_CLIENT_COMMANDS,
  '/retry', '/undo', '/steer', '/s', '/compress', '/compact', '/backup',
  '/new', '/reset', '/clear', '/redraw', '/history', '/save',
  '/rollback', '/agents', '/tasks', '/config', '/bg', '/btw',
  '/branch', '/fork', '/model', '/timestamps', '/ts', '/reload', '/resume',
  '/cron',
]);

/** Parse `/paste`, or null when this is not that command. */
export function parsePasteCommand(text) {
  const trimmed = String(text || '').trim();
  return /^\/paste$/i.test(trimmed) ? { command: '/paste' } : null;
}

/** Parse `/image <path>`; the gateway's image.attach handles quoted and dropped paths. */
export function parseImageCommand(text) {
  const trimmed = String(text || '').trim();
  const match = trimmed.match(/^\/image(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  return { path: (match[1] || '').trim() };
}

/** Split a slash payload into `{name, arg}` for `command.dispatch`. */
export function splitSlashCommand(command) {
  const raw = String(command || '').trim().replace(/^\//, '');
  const match = raw.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (!match) return { name: '', arg: '' };
  return { name: match[1], arg: (match[2] || '').trimEnd() };
}

/** Parse `/copy [N]`; Stage validates the index at submit. */
export function parseCopyCommand(text) {
  const trimmed = String(text || '').trim();
  const match = trimmed.match(/^\/copy(?:\s+(\S+))?$/i);
  if (!match) return null;
  return { arg: (match[1] || '').trim() };
}

/** Parse `/statusbar [on|off|top|bottom]`, or null when this is not that command. */
export function parseStatusbarCommand(text) {
  const trimmed = String(text || '').trim();
  if (trimmed !== '/statusbar' && !trimmed.startsWith('/statusbar ')) return null;
  const arg = (trimmed.split(/\s+/)[1] || '').toLowerCase();
  return { arg };
}

/** Parse `/queue <prompt>`; control verbs are Stage-unsupported. */
export function parseQueueCommand(text) {
  const trimmed = String(text || '').trim();
  const match = trimmed.match(/^\/queue(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  const payload = (match[1] || '').trim();
  const control = /^(list|clear)$/i.test(payload) || /^(edit|rm|move)\s+\d+$/i.test(payload);
  return { payload, control };
}

/** `/stage rooms` lists the registry rooms; `/stage compact` folds the head now. */
export function parseStageCommand(text) {
  const trimmed = String(text || '').trim();
  const match = trimmed.match(/^\/stage(?:\s+(\S+))?(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  return { arg: (match[1] || '').toLowerCase(), rest: (match[2] || '').trim() };
}

/** Deterministic steer payload for a delegated leaf. The parent model must call delegate_task(action='steer'). */
export function steerLeafPayload(leaf, text) {
  const delegationId = String(leaf && leaf.delegationId || '').trim();
  const subagentId = String(leaf && leaf.subagentId || '').trim();
  return `Steer leaf ${delegationId}/${subagentId}: ${String(text || '').trim()}`;
}

/** `/board comment <task_id> <text>` asks the coordinator to call stage_comment. */
export function parseBoardCommand(text) {
  const trimmed = String(text || '').trim();
  const match = trimmed.match(/^\/board(?:\s+(\S+))?(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  return { action: (match[1] || '').toLowerCase(), rest: (match[2] || '').trim() };
}

/** Long or stepped user text is a swarm/kanban offer, not an auto-create. */
export function looksLikeSwarmOffer(text) {
  const raw = String(text || '').trim();
  if (/^\s*\d+[\.)]/m.test(raw)) return true;
  return /\b(swarm|kanban|delegate|and then|step \d)\b/i.test(raw);
}

/** Skill rows from a profile's commands.catalog reply. */
export function skillCatalogItems(catalog) {
  const pairs = Array.isArray(catalog && catalog.pairs) ? catalog.pairs : [];
  const skills = catalog && catalog.skills && typeof catalog.skills === 'object' ? catalog.skills : {};
  return pairs
    .filter((pair) => Array.isArray(pair) && pair[0] && skills[pair[0]])
    .map(([key, desc]) => ({
      text: key,
      meta: desc || 'Skill',
      usage: Number(skills[key].usage) || 0,
    }))
    .sort((a, b) => (b.usage - a.usage) || a.text.localeCompare(b.text));
}

/** Full composer slash menu: registry commands, quick rows, and skills. */
export function slashCatalogItems(catalog) {
  const pairs = Array.isArray(catalog && catalog.pairs) ? catalog.pairs : [];
  const skills = catalog && catalog.skills && typeof catalog.skills === 'object' ? catalog.skills : {};
  const meta = catalog && catalog.commands && typeof catalog.commands === 'object' ? catalog.commands : {};
  const seen = new Set();
  const out = [];
  const local = new Set(STAGE_SLASH_COMMANDS.map((row) => row.text));
  for (const pair of pairs) {
    if (!Array.isArray(pair) || !pair[0]) continue;
    const text = String(pair[0]);
    const normalized = text.startsWith('/') ? text : `/${text}`;
    if (seen.has(normalized) || local.has(normalized)) continue;
    seen.add(normalized);
    const skill = skills[normalized] || skills[text];
    const commandMeta = meta[normalized] || meta[text];
    if (!skill && commandMeta && commandMeta.slash_exec === false && !STAGE_GATEWAY_COMMANDS.has(normalized)) continue;
    out.push({
      text: normalized,
      meta: pair[1] || (skill ? 'Skill' : 'Command'),
      kind: skill ? 'skill' : 'command',
      usage: skill ? Number(skill.usage) || 0 : 0,
    });
  }
  const commands = out.filter((item) => item.kind !== 'skill');
  const skillRows = out.filter((item) => item.kind === 'skill')
    .sort((a, b) => (b.usage - a.usage) || a.text.localeCompare(b.text));
  return [...STAGE_SLASH_COMMANDS, ...commands, ...skillRows];
}
