/**
 * Roster helpers for the plugin-owned Stage room.
 *
 * Stage does not use the gateway's hosted-room `groups.*` API. These helpers
 * build the frozen member list that PluginRoom drives through session RPCs.
 */

export function roomMemberId(profile) {
  return `m-${profile}`;
}

export function buildRoomMembers(profiles, displayNameFor) {
  return profiles.map((p) => ({
    member_id: roomMemberId(p.name),
    profile: p.name,
    handle: p.name,
    display_name: displayNameFor(p),
  }));
}
