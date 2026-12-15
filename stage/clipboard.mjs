/**
 * Clipboard helpers: OSC 52 escape plus a local xclip fallback.
 * Extracted verbatim from entry.mjs at v0.92.0.
 */
import { execFileSync } from 'node:child_process';

/** OSC 52 clipboard payload: works through the terminal without a display server. */
export function clipboardEscape(text) {
  return `\u001b]52;c;${Buffer.from(String(text ?? ''), 'utf8').toString('base64')}\u0007`;
}

/** Copy text to the system clipboard. OSC 52 is the fallback for remote/tmux terminals. */
export function copyToClipboard(text) {
  const value = String(text ?? '');
  if (!value) return false;
  let sent = false;
  try {
    process.stdout.write(clipboardEscape(value));
    sent = true;
  } catch {
    // stdout may be closed during shutdown; xclip below still covers a local terminal.
  }
  const display = process.env.DISPLAY;
  if (!display) {
    return sent;
  }
  try {
    // `input` only reaches the child when stdin is a pipe. `stdio: 'ignore'`
    // silently discards it, so xclip cleared the clipboard instead of setting it.
    const env = { DISPLAY: display, PATH: process.env.PATH || '' };
    if (process.env.HOME) env.HOME = process.env.HOME;
    if (process.env.XAUTHORITY) env.XAUTHORITY = process.env.XAUTHORITY;
    execFileSync('xclip', ['-selection', 'clipboard'], {
      input: value,
      timeout: 3000,
      stdio: ['pipe', 'ignore', 'ignore'],
      env,
    });
    sent = true;
  } catch {
    // No xclip/display: OSC 52 is the remaining path.
  }
  return sent;
}
