# Security Specification — BiscaHub Online Rooms

## 1. Data Invariants
1. **No PII in Firestore**: Room documents (`/rooms/{roomCode}`) never store user emails, phone numbers, or real-world contact data—only public table nicknames (`hostName`, `lobbyPlayers[].name`, max 24 chars) and opaque Firebase Auth UIDs.
2. **Host Identity Integrity**: On room creation, `hostUid` must equal `request.auth.uid`, `memberUids` must equal `[request.auth.uid]`, `status` must be `'LOBBY'`, `match` must be `null`, and `createdAt`/`updatedAt` must equal `request.time`.
3. **Immutability**: `roomCode`, `hostUid`, and `createdAt` can never change after room creation.
4. **Action-Scoped Updates**:
   - `joinLobby`: Only when `status == 'LOBBY'`, only adds `request.auth.uid` to `memberUids` (bounded `<= 8`) and one seat to `lobbyPlayers`, without altering `rules`, `status`, or `match`.
   - `leaveLobby`: Only when `status == 'LOBBY'`, non-host removes only their own `request.auth.uid` from `memberUids`.
   - `hostManageLobby`: Only `hostUid` can update `rules`, `lobbyPlayers`, `memberUids`, `status`, `match`, keeping `hostUid` in `memberUids`.
   - `updateMatch`: Only active `memberUids` can update `match` and `updatedAt` while `status == 'PLAYING'`.
5. **No Blanket List Scraping**: `allow list` on `/rooms` enforces `request.auth.uid in resource.data.memberUids` with zero `get()`/`exists()` calls.
6. **Path & Size Hardening**: `roomCode` matches `^[A-Z0-9]{4,12}$`; all strings, maps, and arrays have strict `.size()` bounds (`memberUids.size() <= 8`, `lobbyPlayers.size() <= 8`).

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Create**: Create `/rooms/ABCD12` without auth -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof**: Create/update with `request.auth.token.email_verified == false` -> `PERMISSION_DENIED`.
3. **Host Spoofing on Create**: Create room with `hostUid: "victim_uid"` != `request.auth.uid` -> `PERMISSION_DENIED`.
4. **Ghost / Shadow Field Injection**: Create room including extra key `isAdmin: true` -> `PERMISSION_DENIED`.
5. **Invalid Room Code Path Poisoning**: Create `/rooms/bad-code-with-1500-chars...` -> `PERMISSION_DENIED`.
6. **Client Timestamp Forgery**: Create or update with backdated `createdAt` or `updatedAt` != `request.time` -> `PERMISSION_DENIED`.
7. **Collection Scraping (`list`)**: Query `collection(db, 'rooms')` without `where('memberUids', 'array-contains', uid)` -> `PERMISSION_DENIED`.
8. **Join While Playing**: Attempt `joinLobby` when `existing().status == 'PLAYING'` -> `PERMISSION_DENIED`.
9. **Hijack Rules on Join**: Attempt `joinLobby` updating `rules` or `hostUid` alongside `memberUids` -> `PERMISSION_DENIED`.
10. **Add Another User's UID on Join**: Attempt `joinLobby` adding `"other_uid"` instead of `request.auth.uid` -> `PERMISSION_DENIED`.
11. **Non-Member Match Tampering**: Non-member attempts to update `match` during `'PLAYING'` -> `PERMISSION_DENIED`.
12. **Array Overflow DoS**: Attempt to write `memberUids` or `lobbyPlayers` with 9+ items -> `PERMISSION_DENIED`.
