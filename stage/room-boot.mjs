/**
 * Gateway connection boot and lifecycle for the hosted room.
 *
 * One host-scoped socket serves every thread. A thread switch reuses the open
 * socket and only rebuilds the room driver, so switching threads never mints a
 * new ticket or waits on the gateway ticket broker.
 */
import React from 'react';
import { connectRaw, abortSocket } from './gateway-client.mjs';
import { backoffDelay, isTerminalError, attemptAllowed } from './reconnect.mjs';
import { skinMapFromReady } from './profile-settings.mjs';
import { buildTheme, skinAgentName } from './stage-model.mjs';
import { DEFAULT_HOME, RECONNECT_MAX, ROOM_STATE_PATH, UNREAD_STATE_PATH } from './stage-config.mjs';
import { loadUnreadState } from './unread-store.mjs';

export function useRoomConnection({
  wsRef,
  connRef,
  skinRef,
  profileSkinsRef,
  defaultAgentRef,
  profilesRef,
  setOnline,
  setNotice,
  setBootPhase,
  setTheme,
  setThreadMaps,
  setNotifiedAt,
  setConnEpoch,
  recolorProfiles,
  loadThreadMaps,
}) {
  React.useEffect(() => {
    let cancelled = false;
    let reconnectTimer = null;
    let reconnectAttempt = 0;
    const onEvent = (params) => {
      if (params && params.type === 'skin.changed' && params.payload && params.payload.profile) {
        profileSkinsRef.current.set(params.payload.profile, params.payload);
        recolorProfiles();
        return;
      }
      try { connRef.current?.handleEvent(params); } catch { /* a frame must not break the room */ }
    };
    const handleClose = (err, ws) => {
      if (cancelled) return;
      if (ws && wsRef.current && ws !== wsRef.current) return;
      setOnline(false);
      if (connRef.current) connRef.current.online = false;
      setNotice(`gateway closed: ${err.message}; reconnecting…`);
      scheduleReconnect();
    };
    const connect = async () => {
      const raw = await connectRaw(DEFAULT_HOME, onEvent, undefined, handleClose, (phase) => {
        if (!cancelled) setBootPhase(phase);
      });
      if (cancelled) { abortSocket(raw.ws); return; }
      wsRef.current = raw.ws;
      try {
        setBootPhase('roster');
        skinRef.current = raw.skin || {};
        profileSkinsRef.current = skinMapFromReady(raw);
        const palette = buildTheme(skinRef.current);
        setTheme(palette);
        defaultAgentRef.current = skinAgentName(skinRef.current);
        const profs = await raw.rpc('profiles.list', { include_sessions: false });
        const rows = Array.isArray(profs.profiles) ? profs.profiles : [];
        profilesRef.current = rows;
        const maps = loadThreadMaps(rows, ROOM_STATE_PATH);
        const globalUnread = loadUnreadState(UNREAD_STATE_PATH).unread;
        maps.unread = globalUnread;
        setThreadMaps(maps);
        const seeded = {};
        for (const [name, count] of Object.entries(globalUnread)) {
          if (Number(count) > 0) seeded[name] = maps.unreadAt[name] ?? maps.lastAt[name] ?? Date.now();
        }
        setNotifiedAt(seeded);
        connRef.current = { rpc: raw.rpc, online: true };
        reconnectAttempt = 0;
        setOnline(true);
        setConnEpoch((n) => n + 1);
      } catch (err) {
        if (wsRef.current === raw.ws) wsRef.current = null;
        abortSocket(raw.ws);
        throw err;
      }
    };
    const scheduleReconnect = () => {
      if (cancelled || reconnectTimer) return;
      if (!attemptAllowed(reconnectAttempt, RECONNECT_MAX)) {
        setNotice('gateway offline; restart Stage after the gateway is back');
        return;
      }
      const delay = backoffDelay(reconnectAttempt);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connect().catch((err) => {
          if (cancelled) return;
          if (isTerminalError(err)) {
            setNotice(`gateway bootstrap failed: ${err.message}`);
            return;
          }
          setNotice(`reconnect: ${err.message}`);
          scheduleReconnect();
        });
      }, delay);
    };
    connect().catch((err) => {
      if (cancelled) return;
      setOnline(false);
      setNotice(isTerminalError(err)
        ? `gateway bootstrap failed: ${err.message}`
        : `hosted room: ${err.message}`);
      if (!isTerminalError(err)) scheduleReconnect();
    });
    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      abortSocket(wsRef.current);
    };
  }, [recolorProfiles, wsRef, connRef, skinRef, profileSkinsRef, defaultAgentRef, profilesRef, setOnline, setNotice, setBootPhase, setTheme, setThreadMaps, setNotifiedAt, setConnEpoch, loadThreadMaps]);
}
