# NEXUS-09

NEXUS-09 is a private member-community website with a CSS-rendered, 3D-style lab, member ID cards, one-time invitations, private rooms with separate access codes, and room-specific group chats.

The app has two modes:

- **Demo:** fictional members and browser-only sample chat. It is selected by default until Supabase is configured.
- **Live:** Supabase Auth, database-backed invitations and profiles, server-verified room access, and Realtime chat.

## Run the demo

Open `index.html` in a modern browser, or run a local static server from this folder:

```powershell
python -m http.server 8767 --bind 127.0.0.1
```

Visit `http://127.0.0.1:8767/?demo=1`. Demo codes are `LAB-0427` and `ROOM-091`. Demo members and messages are fictional and local to the browser.

On the public website, the sign-in screen also lists a demo ID and password. Entering them opens the same fictional browser-only demo; they are not real NEXUS-09 credentials and do not access Supabase member accounts or messages.

At phone widths, navigation moves to a swipeable app-style bottom bar for easier one-handed use.

## Install on Android

After the PWA files have been deployed to the HTTPS website, open it in Chrome on Android and use **INSTALL APP** when offered. If the button is not shown, open Chrome's menu and select **Install app** or **Add to Home screen**. The installed app opens in its own window. The app shell can be cached for offline launch, but sign-in, chat, and other private content still require an internet connection and are never stored by the service worker.

## Build the signed Android APK

The Capacitor Android app packages the real website in a native Android shell. It uses the same Supabase backend and needs internet for sign-in, chat, and other live features.

1. Install Node.js, Android Studio, and the Android SDK (API 36 or newer), then accept the SDK licenses.
2. From `android-app/`, run `npm install`.
3. Generate a release keystore outside the repository and keep a secure backup. For example, from PowerShell:

   ```powershell
   keytool -genkeypair -v -keystore "$HOME\nexus09-release.jks" -alias nexus09-release -keyalg RSA -keysize 2048 -validity 10000
   ```

   Keep the keystore and its passwords private. Do not commit or send them in chat. Anyone with the key can publish an APK that Android accepts as an update to your app.
4. In the same PowerShell session, set `NEXUS_RELEASE_STORE_FILE` to the keystore's absolute path, `NEXUS_RELEASE_KEY_ALIAS` to `nexus09-release`, and set `NEXUS_RELEASE_STORE_PASSWORD` and `NEXUS_RELEASE_KEY_PASSWORD` to the passwords entered when creating the keystore. The build reads these values from the process environment; it does not save them in the project.
5. From `android-app/`, run `npm run android:release`. The signed APK is created at `android-app/android/app/build/outputs/apk/release/app-release.apk`.
6. Verify the signed APK on test devices before distributing it. Future updates must use the same release keystore and a higher `versionCode`; back up the keystore securely because losing it prevents updating installs signed with it.

The release build stages the website and its public Supabase configuration into the APK, then synchronizes the Android project. Keep the Supabase service-role key and all private administrative secrets out of `config.js`. A later website update is not automatically applied to an already-built APK; rebuild and redistribute it.

## Android one-to-one calls

The Android app supports individual voice and video calls from the **Calls** navigation option, member profiles, and direct-message conversations without requiring room access. The native app disables WebView pinch-to-zoom; browser and PWA zoom controls remain available. Existing room and Power Room call controls remain. Member-to-member calls have no fixed duration limit while both devices maintain a connection; stale calls are released after a 90-second heartbeat timeout. Room/Power Room calls end when their access expires. Group calls are not included. Calls use browser-native WebRTC with direct peer-to-peer media and Supabase for authorization/signaling; the client includes callback/prefixed WebRTC fallbacks and lower-resolution video constraints for older WebViews. This does not make every old phone compatible: Android 7 (the current minimum SDK), a WebView with WebRTC support, and working microphone/camera hardware are still required. Keep Android System WebView updated on both devices. There is no paid calling provider or TURN relay, so direct calls can fail on restrictive mobile/Wi-Fi networks; TURN is needed for more reliable connections across those networks. Firebase Cloud Messaging (FCM) delivers incoming call alerts while the app is in the background. Firebase Cloud Messaging has no per-message fee, but Firebase/Supabase account quotas and limits still apply. Android does not guarantee delivery after the user force-stops the app.

To enable calls on an existing live deployment:

1. Apply [`supabase/migrations/20261218_one_to_one_calls.sql`](./supabase/migrations/20261218_one_to_one_calls.sql) after the existing room, Power Room, and Realtime migrations.
2. Apply [`supabase/migrations/20261219_member_to_member_calls.sql`](./supabase/migrations/20261219_member_to_member_calls.sql) to enable unrestricted member-to-member call authorization.
3. Deploy the call API with `supabase functions deploy manage-calls`.
4. In Firebase, register an Android app with package ID `com.leegon.nexus09` and enable the Firebase Cloud Messaging API. Add the Firebase service account's **Firebase Cloud Messaging API Admin** role.
5. Download that Firebase Android app's `google-services.json` to `android-app/android/app/google-services.json`. This local config is git-ignored; do not commit it.
6. In Supabase's Edge Function secrets, set `FIREBASE_SERVICE_ACCOUNT_JSON` to the Firebase service-account JSON. Keep this private key on the server only; never put it in app assets, `config.js`, or the APK.
7. Rebuild and install the Android APK. Members must enable call notifications; Android 14+ may also require allowing NEXUS-09 full-screen notifications. If the app shows **ALLOW LOCK-SCREEN CALLS**, tap it and grant the Android full-screen notification access in Settings. Both people need an active NEXUS-09 member account. Room and Power Room calls still require their existing access.

An incoming call rings for 45 seconds. Both members must grant microphone permission; video calls also need camera permission. The APK requests these permissions when a call starts. Incoming notifications include answer/decline actions and provide a foreground fallback if the in-app call inbox misses a push; the app dismisses that notification when it receives the matching Realtime event. Active calls can use Android picture-in-picture; the call UI provides speaker routing and front/back camera switching. Android notification settings, battery restrictions, network conditions, and force-stopping the app can affect whether an alert appears.

## Owner member and room management

The Main Owner can permanently remove another member from Ownership Settings. The member's account, profile, messages, direct conversations, call history, and uploaded room/Power Room chat media are deleted; the person must receive a new invite to join again. The Main Owner and Sub-owner can archive and reactivate private rooms. The Main Owner can permanently delete a non-default room; this also deletes its saved messages, attachments, room access sessions, and room-call history. New rooms can be created with a required code or open to any signed-in NEXUS-09 member; the default room's existing code is unchanged. The default room cannot be archived or deleted. Deploy the `manage-members` and `manage-rooms` Edge Functions, apply [`supabase/migrations/20261221_owner_media_cleanup_permissions.sql`](./supabase/migrations/20261221_owner_media_cleanup_permissions.sql) to grant the backend service role read access to room media paths, and apply [`supabase/migrations/20261222_owner_room_delete_permission.sql`](./supabase/migrations/20261222_owner_room_delete_permission.sql) to allow that role to delete room rows.

## Room photo and video sharing

Apply [`supabase/migrations/20261219_private_room_media.sql`](./supabase/migrations/20261219_private_room_media.sql) after the community, multi-room, Power Room, and Power Room access migrations. Then apply [`supabase/migrations/20261219_fix_room_media_session_permissions.sql`](./supabase/migrations/20261219_fix_room_media_session_permissions.sql) to use the room-access security function in Storage policies instead of directly reading `room_sessions`. Apply [`supabase/migrations/20261222_optional_rooms_and_dm_media.sql`](./supabase/migrations/20261222_optional_rooms_and_dm_media.sql) to enable no-code rooms and private DM photo/video attachments. The migrations create a private Supabase Storage bucket and policies that require active access to the matching room, unlocked Power Room, or participating direct conversation. Publish the updated website after the migrations; rebuild the Android APK separately when ready. Each message can include one optional photo (up to 10 MB) or video (up to 50 MB and 60 seconds). The app checks photo/video size and video duration before upload; the private bucket enforces a 50 MB per-object limit and allowed media types. Room/Power Room media uses short-lived URLs bounded by room access; DM media uses short-lived URLs and is restricted to the two conversation participants. Supabase Storage quotas and project limits still apply.

## Set up the live backend

You need a Supabase project and the Supabase CLI. Keep the service-role key and the owner bootstrap code private; neither belongs in `config.js`.

1. Create a Supabase project and open its **SQL Editor**.
2. Run the complete [`supabase/schema.sql`](./supabase/schema.sql). It creates the tables, security-definer access helpers, Row Level Security policies for data and private Realtime channels, and Realtime publication entries.
3. In **Authentication → Sign In / Providers**, enable the Email/password provider. Disable public sign-ups if the project setting allows it; the app creates users through its server-side Admin API functions, not public Auth sign-up.
4. Install/sign in to the Supabase CLI, then link this folder to the project:

   ```powershell
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   ```

5. Generate a random owner bootstrap code of at least 24 characters and add it as the `NEXUS_BOOTSTRAP_CODE` Edge Function secret in the Supabase dashboard's project secrets settings. Use a password manager to store it; do not put it in a browser file or paste it into a command that may be saved in shell history.

6. Deploy the Edge Functions:

   ```powershell
   supabase functions deploy bootstrap-owner
   supabase functions deploy join-with-invite
   supabase functions deploy create-invite
   supabase functions deploy unlock-room
   supabase functions deploy manage-rooms
   supabase functions deploy manage-ownership
   ```

   Supabase supplies `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to deployed Edge Functions. Do not copy the service-role key into the website.

7. In the Supabase dashboard, open **Project Settings → API**. Put the project URL and the public `anon` key in `config.js`:

   ```js
   window.NEXUS_CONFIG = {
     supabaseUrl: "https://YOUR_PROJECT_REF.supabase.co",
     supabaseAnonKey: "YOUR_PUBLIC_ANON_KEY"
   };
   ```

   The anon key is intended for browser use. Database safety depends on the supplied RLS policies remaining enabled. Do not add a service-role key here.

8. Host the static files over HTTPS. Open the site and select **FIRST SETUP**. Enter the bootstrap code, create the first owner member ID and secret code, and choose a room code. The bootstrap code is one-use because the database refuses a second owner initialization. After setup, remove `NEXUS_BOOTSTRAP_CODE` from Edge Function secrets; this disables further owner-setup attempts.
9. Sign in as the owner. Generate a one-time invite and share it privately. The invited person opens the link, chooses their own member ID and secret code, and signs in. Any current member can create an invite. Invites expire after 72 hours and can only be redeemed once.
10. Share the room code privately with members. Entering it grants that signed-in member server-checked room access for 30 minutes; chat history and sending are denied by database policies when the session expires.

## Community feature upgrade

To add owner announcements, member-selected emoji reactions, private direct messages, message reports, temporary mutes, and the Main Owner/Sub-owner roles to an existing deployment:

1. Run [`supabase/migrations/20261014_community_features.sql`](./supabase/migrations/20261014_community_features.sql) in the project's Supabase SQL Editor.
2. Run [`supabase/migrations/20261014_ownership_roles.sql`](./supabase/migrations/20261014_ownership_roles.sql) after the community migration. It preserves existing members and messages, adds the Sub-owner role, and installs server-side ownership controls.
3. Deploy the new `manage-ownership` Edge Function: `supabase functions deploy manage-ownership`.
4. Run [`supabase/migrations/20261014_ownership_roles_multi_room_chat.sql`](./supabase/migrations/20261014_ownership_roles_multi_room_chat.sql) after the community and ownership migrations. It preserves the existing inner-circle room and its messages, then enables separate room-code sessions and room-scoped chat access.
5. Deploy the updated `unlock-room` and new `manage-rooms` Edge Functions:

   ```powershell
   supabase functions deploy unlock-room
   supabase functions deploy manage-rooms
   ```

6. Run [`supabase/migrations/20261015_owner_power_room.sql`](./supabase/migrations/20261015_owner_power_room.sql) in the SQL Editor. This creates a separate owner-team chat whose history does not expire with ordinary room access; RLS and private Realtime policies restrict it to the Main Owner and Sub-owner.
7. Run [`supabase/migrations/20261015_power_room_unread.sql`](./supabase/migrations/20261015_power_room_unread.sql) to enable per-account unread tracking for the Power Room.
8. Run [`supabase/migrations/20261015_power_room_pin.sql`](./supabase/migrations/20261015_power_room_pin.sql) to let the Owner and Sub-owner pin one message at a time.
9. Run [`supabase/migrations/20261015_163500_message_replies.sql`](./supabase/migrations/20261015_163500_message_replies.sql) to add reply links to group, Power Room, and direct messages. It keeps existing messages intact and enforces that replies stay within their original room or conversation.
10. Run [`supabase/migrations/20261016_power_room_code_gate.sql`](./supabase/migrations/20261016_power_room_code_gate.sql) to require a shared secret code for Power Room reads, writes, and Realtime; the code is hashed, attempts are rate-limited, and each successful unlock lasts 30 minutes.
11. Deploy the `manage-power-room` Edge Function: `supabase functions deploy manage-power-room`.
12. Run [`supabase/migrations/20261016_message_delete.sql`](./supabase/migrations/20261016_message_delete.sql) to allow members to delete their own chat messages and the Owner/Sub-owner to delete any message. Database policies require the appropriate room, conversation, or Power Room access.
13. Commit and push the updated website files to `main`. The GitHub Pages workflow publishes `index.html`, `styles.css`, `app.js`, `config.js`, `real-app.js`, `demo.js`, `community-features.js`, `chat-replies.js`, `call-client.js`, `install.js`, `sw.js`, `manifest.webmanifest`, and the complete `icons/` folder.
14. Wait for GitHub Pages to finish deploying, then sign in again or refresh the live website. The Main Owner must set the shared Power Room code in Ownership Settings before either owner-team member can unlock it.
15. The Main Owner can appoint one Sub-owner. Both can post, pin, and delete announcements; review reports; delete reported messages; and mute members for 1 hour, 24 hours, or 7 days. Members can start DMs from a member ID card without room unlock. Members can delete their own messages from rooms, Power Room, and direct messages; Owner/Sub-owner can delete any message. Deleting a message removes it for everyone, and replies to it keep working without the quoted text. Only the owner team sees the Power Room entry; both owner-team members must enter the shared code to unlock the chat for 30 minutes. Its history remains until an administrator removes it and initially displays the latest 100 messages. Role-based database and private Realtime policies enforce access. The Power Room unread badge is per-account, counts messages from the other owner-team member, and clears when opened. The owner team can pin one Power Room message; a pinned message stays visible at the top of the chat until replaced or unpinned.
16. The Main Owner/Sub-owner can create rooms with unique private access codes and archive non-default rooms. Room names are visible to members, but chat history and sending require that room's code. Five incorrect attempts for one room lock access to that room for 15 minutes; successful access lasts 30 minutes. Archiving retains messages but immediately revokes active room sessions.
17. In Ownership settings, the Main Owner must set a separate, unique transfer secret (minimum 16 characters; a random password-manager secret is recommended). Only its SHA-256 hash is stored. Replacing it requires the current secret; five failed secret checks lock transfers for 15 minutes. Keep the secret separate from the owner login. If it is lost, a trusted backend administrator can reset the hash with `update public.ownership_transfer_secrets set secret_hash = null, updated_at = now() where singleton = true; delete from public.ownership_transfer_attempts;`, then the Main Owner can set a new secret. A successful transfer makes the selected member Main Owner and the former Main Owner Sub-owner; a previous Sub-owner is demoted to member if another person receives ownership.
18. Keep all supplied RLS policies enabled. Ownership, room access, and role changes are performed by server-side Edge Functions, never by directly updating protected records from the browser.
19. Regular members' ID cards flip to show the profile QR and a circular verified-member stamp on the back; Owner and Sub-owner cards are unchanged. A regular member can open their own ID card and select **SHOW MY MEMBER PASS** to create a full-size QR profile link. The QR contains only the public member ID and site URL; scanned links require an authenticated NEXUS-09 account, and the profile is resolved from the signed-in roster. QR generation runs in the browser using the pinned `qrcode` library from esm.sh; the URL is not sent to a QR-generation service.

## Verify before inviting people

Use two separate browsers/devices and confirm all of the following:

- Owner setup works once, and cannot initialize another owner.
- A valid invite creates a member; an invalid, expired, or already-used invite does not.
- The 30-member limit holds, including when two people try to use the last place at once.
- A signed-in member can invite another member, and only a member can create invites.
- The correct room code unlocks only its matching room; an incorrect code does not.
- Messages, reactions, and private Realtime updates never cross room boundaries.
- Messages and new roster entries appear in the other member's session.
- In an unlocked ordinary room, send a photo-only message, a video-only message, and each with a caption; confirm only members with active access can load the attachments. Check the 10 MB photo, 50 MB video, and 60-second video limits.
- Repeat photo/video upload and access checks in the unlocked Power Room; confirm ordinary room members cannot access those attachments.
- Group chat, Power Room, and direct-message windows expand to nearly the full screen; their message history grows to fill the available space while the composer stays visible.
- Five incorrect room-code attempts lock that member out for 15 minutes; chat reads and writes fail after the 30-minute room session expires.
- The Main Owner sets a shared Power Room code in Ownership Settings; both owner-team members need it, five wrong attempts lock entry for 15 minutes, and Power Room reads/writes/realtime stop after the 30-minute unlock expires.
- Members can delete their own messages in room chats, Power Room, and direct messages; Owner/Sub-owner can delete any message. Confirm the deletion disappears for both participants and replies to that message still render safely.
- No service-role key or owner bootstrap secret appears in browser files, browser network responses, or the deployed website.
- A regular member can generate their QR pass; scanning it while signed out leads to member sign-in and then opens the correct profile, while unknown IDs show a not-found notice.
- Reply to messages in group rooms, the Power Room, and direct messages; confirm the quoted message is saved and remains scoped to the original chat.
- On two Android devices, verify one-to-one voice and video calls in an ordinary room and between the unlocked owner-team members in Power Room. Confirm non-members cannot list or signal calls, incoming calls can be answered/declined, and room access expiry prevents further call signaling.
- Verify incoming alerts with the app in foreground and background, after swiping it away, with notification/full-screen permission denied, and after Android force-stop. Confirm no group-call option is exposed and calls may fail on networks that need a TURN relay.

The NEXUS-09 Supabase project is connected, all eight Edge Functions (including `manage-power-room` and `manage-calls`) are deployed, Email/password authentication is enabled, direct public sign-ups are disabled, and the owner account is initialized. The one-time `NEXUS_BOOTSTRAP_CODE` secret was removed after owner setup. Apply the community-feature migrations before publishing their matching website files. Verify invitations, room-code lockout and expiry, DMs, reactions, moderation, calls, and multi-device Realtime before treating the site as production-ready.

The Android build marks its bundled configuration as a native app and always opens the Supabase-connected sign-in flow; the browser-only sample experience must not be packaged as the Android app.

## Account recovery and safety

There is no email-based password recovery or in-app reset feature. If a member loses their secret code, an administrator must reset the password using a trusted backend with Supabase's Auth Admin API; never put the service-role key in the browser. Deleting a profile also deletes that member's messages due to the database foreign key.

Member IDs are backed by synthetic addresses ending in the reserved `.invalid` domain so Supabase Auth can authenticate without collecting email. Verify that account creation and password sign-in work with the selected Supabase Auth version before inviting members. These aliases cannot receive email.

The lab art is CSS, not a downloadable 3D model. Do not reuse demo codes or demo member data for real access.
