# Yosi HQ Firestore Security Specification

## 1. Data Invariants
1. Every document under `/users/{userId}/...` can only be read or written by the authenticated, email-verified user whose `request.auth.uid == userId`.
2. Every document enforces `ownerId == request.auth.uid` on creation and forbids changing `ownerId` or `createdAt` on update.
3. Timestamps `createdAt` and `updatedAt` must equal `request.time` on creation, and `updatedAt` must equal `request.time` on update.
4. `SecurityConfig` stores only salted PBKDF2 verifiers (`pbkdf2$<salt>$<hash>`) and never accepts unknown/ghost fields.
5. `LauncherApp` URLs must match `^https?://.+` and cannot store `javascript:` or `data:` launch URLs.
6. Visible apps (`/users/{userId}/apps`) require `isHidden == false`; Hidden Vault apps (`/users/{userId}/vaultApps`) require `isHidden == true`.

## 2. Adversarial Payloads Tested ("Dirty Dozen")
1. Cross-user read/list on `/users/otherUid/apps` -> `PERMISSION_DENIED`.
2. Unauthenticated read/write on any path -> `PERMISSION_DENIED`.
3. Unverified email (`email_verified == false`) attempting read/write -> `PERMISSION_DENIED`.
4. Ghost field injection (`isAdmin: true`) in `SecurityConfig` or `LauncherApp` -> rejected by `keys().hasOnly(...)`.
5. `ownerId` spoofing (`ownerId: "victimUid"`) inside `/users/attackerUid/apps/app1` -> rejected by `ownerId == request.auth.uid`.
6. Document ID poisoning (`categoryId` > 128 chars or invalid chars) -> rejected by `isValidId()`.
7. Client-forged `createdAt` or `updatedAt` timestamp -> rejected by `== request.time`.
8. Mutating `createdAt` or `ownerId` during `update` -> rejected by immutability gate.
9. Injecting `javascript:alert(1)` in `LauncherApp.url` -> rejected by `matches('^https?://.+')`.
10. Putting a hidden app (`isHidden: true`) in `/users/{uid}/apps` or visible app (`isHidden: false`) in `/users/{uid}/vaultApps` -> rejected by collection invariant.
11. Resource exhaustion (>400KB `iconValue` or >600KB `brandLogo` or >80-char app name) -> rejected by `.size()` bounds.
12. Query without owner scope on `list` -> rejected by `resource.data.ownerId == request.auth.uid`.
