# Voxly live test checklist

These are manual checks for real Windows applications and audio devices. Do not start a microphone or loopback recording, or submit captured audio/transcripts to Groq, until the user has approved that specific test and the data flow.

## Paste and focus

1. Open **Settings → Diagnostics** in Voxly.
2. Select **Arm paste self-test**.
3. Focus an empty text field in the destination app and press **Ctrl+Alt+F24** within 60 seconds.
4. Confirm the fixed phrase appears, the original clipboard is restored when possible, and Diagnostics logs the time, status, and destination app without storing pasted text.
5. Repeat with:
   - Notepad
   - Microsoft Word, in a local unsaved document
   - Chrome, in a local test page with a text field
   - VS Code, in a local unsaved file
   - Google Docs only after explicit approval; pasted text may sync to Google.
6. Confirm a minimized destination window is restored and focused, and that Voxly reports a copy fallback rather than pasting into the wrong window if Windows denies focus.

## Hold-to-talk and dictation

1. Configure a global shortcut and select **Hold to talk**.
2. With explicit recording approval, press and hold the shortcut, speak a short test phrase, then release it.
3. Confirm the capture overlay follows the shortcut, release stops capture, and the transcript is not pasted into a different application.
4. Repeat in toggle mode and confirm the second shortcut press stops capture.

## Microphone, loopback, pause, and meeting summary

Do not run this section until the user approves a live recording. Voxly captures microphone audio, optionally captures Windows loopback audio, uploads audio chunks to its configured Groq API for transcription, and sends the resulting transcript to Groq for meeting summarization.

1. Create a test meeting in Voxly and start recording with **Include desktop audio** both off and on.
2. In a test call in Zoom, verify microphone speech and remote participant audio are captured only when the corresponding sources are enabled.
3. Repeat in a test call in Google Meet.
4. Pause, speak during the pause, resume, and confirm the paused interval is not included in the recording.
5. Record for over one minute to exercise chunk rotation; stop and confirm chunks are processed in order.
6. Confirm the transcript, summary, key points, action items, and history entry are saved; verify Roman Urdu/English wording without assuming perfect recognition.
7. Confirm microphone and loopback tracks stop after finishing or cancelling.

## Automatic meeting detection

These checks use `reg.exe` microphone-use records for desktop apps and Windows UI Automation to check Google Meet's live call controls in Chrome. Registry checks run every three seconds; Chrome window inspection is cached for 15 seconds so Voxly does not launch PowerShell on every poll. They do not start a recording; only select **Record** in Voxly's prompt after confirming everyone on the call has agreed to recording.

1. In **Settings → Meeting detection**, leave detection off while checking the watched-app list. Confirm Zoom, Teams, Webex, Slack, Discord, Chrome, Edge, and Firefox can be selected independently; browser matches are marked lower confidence.
2. No browser extension is needed. Keep the Google Meet Chrome window open and confirm the Meet page is accessible through Windows UI Automation. Voxly looks for the live call's **Leave call** button; it does not read page text or capture audio for detection.
3. Enable detection and join a test call in one watched app. Confirm Voxly waits for a confirmed signal, then shows a non-focusable prompt with **Record** and **Not now**. Confirm no audio is captured before you choose **Record**.
4. Choose **Not now** and confirm the same active call does not prompt again. End the call, start a new one, and confirm detection can prompt again.
5. Use **Snooze 1 hour** in Settings and confirm prompts are suppressed during the snooze.
6. In a separate approved call, choose **Record**. Confirm the disclosure identifies microphone/computer audio capture and Groq as the transcription and summary destination. Check pause/resume, then stop and verify the completed meeting, transcript, summary, and history entry.
7. During an approved detection-started recording, leave the call and wait at least 20 seconds. Confirm Voxly asks whether to stop; verify **Keep recording** suppresses another end prompt for five minutes and that call activity resuming resets the idle timer.
8. With Google Meet open in Chrome but outside a call, confirm the page title and lobby controls do not prompt. Join the call and confirm Voxly detects the live **Leave call** control and prompts after confirmation.
9. Review **Settings → Diagnostics → Meeting detection logs**. Confirm call-control detection messages appear and contain status only, with no audio, transcript, or meeting content.

## Meeting notch states, cues, and display behavior

Only test recording controls in a call where every participant has agreed to recording. Generated cues use Web Audio and are gated against active microphone or loopback capture; use the settings test buttons only when no recording is active.

1. In **Settings → General**, check the master sound switch, Dictation cues, Meeting cues, and Pop-up sounds. Confirm turning the master off mutes all generated cues.
2. With meeting detection enabled, join a test Zoom or Microsoft Teams call. Confirm the top-middle card says **Meeting detected**, has a shrinking 15-second bar, and stays non-focusable. Confirm **Record** starts only after you select it and **X** / **Not now** dismisses the prompt for that microphone session.
3. Let a detected prompt expire. Confirm it collapses without starting a recording, then verify the same active call does not immediately prompt again.
4. In a separate approved Zoom or Teams call, select **Record**. Confirm the notch shows a recording indicator, elapsed time, pause/resume, and **Stop**. Stop only by selecting the button; verify the transcript and summary are saved.
5. In an approved detection-started recording, wait for the inactivity prompt. Confirm **No** keeps the recording active and suppresses another end prompt for five minutes. Let the prompt time out and verify the recording continues. Confirm **Yes** is the only end-prompt action that stops and processes the recording.
6. Join a Chrome Google Meet call and verify the same prompt and explicit-consent behavior. Check both the browser's possible-meeting label and the live-call detection behavior.
7. While a dictation or result card is visible, trigger a meeting prompt in a separate test session if available. Confirm it waits until the voice card collapses and never overlaps it or takes keyboard focus.
8. Repeat prompt visibility and button interaction while a fullscreen video or fullscreen presentation is active. Confirm the topmost card remains visible where Windows allows and keyboard focus stays in the foreground app.
9. With a second monitor connected, trigger a prompt and confirm it is centered flush to the top edge of the primary display. Recheck after changing display resolution or reconnecting the monitor.
10. Start microphone-only and loopback-enabled recordings separately. Confirm test sounds are suppressed during either capture, including while a meeting-end prompt is visible; after stopping, confirm the deferred meeting-end cue may play.

## Google Calendar and Gmail

Do not perform this section until the Google OAuth credentials are configured and the user approves each Google API request.

1. Open Google Cloud setup instructions in `docs/google-oauth-setup.md`, create a Desktop OAuth credential, and add the client ID and optional client secret to the main-process `.env`.
2. From the login screen, select **Continue with Google**, approve the native confirmation, complete the browser consent, and confirm the verified account name/email appear.
3. Restart Voxly and confirm the encrypted Google sign-in restores the same account. Select **Sign out** and confirm local sign-out completes; the app reports if Google revocation could not be confirmed.
4. If testing offline handling, disconnect the network before an expired session refresh and confirm Voxly reports the refresh problem rather than silently presenting a cloud session. Restore connectivity and sign in again.
5. Open **Meetings → Connections**, select **Connect Google**, approve the separate Calendar/Gmail scopes, and verify the account status.
6. Open **Meetings → Calendar → Load Google events**, approve the read request, and verify events and any Meet join links appear. Confirm events are read-only.
7. Select **Read selected threads**, approve the Gmail metadata request, choose a real thread, then select **Read selected thread** and approve reading its plain-text bodies.
8. Enter a reply and select **Create Gmail draft**. Approve the native confirmation, then verify the item is a Gmail draft rather than a sent email.
9. Disconnect the Calendar/Gmail integration and verify its local encrypted token file is removed. Google sign-in is a separate session and must be signed out separately.

## MCP servers and Slack

1. In **Meetings → Connections**, select **Official servers**. Confirm the filesystem server arguments are restricted to `docs/mcp-sandbox` and the time server is configured.
2. Connect only after approving the native confirmation. Confirm the filesystem server cannot access files outside its sandbox.
3. To verify Slack, configure `SLACK_BOT_TOKEN` and `SLACK_TEAM_ID` in the main-process `.env` (and optionally `SLACK_CHANNEL_IDS`), restart Voxly, and configure the official servers again.
4. Inspect the displayed Slack tools. Approve each tool call individually; verify mutating calls are never executed without confirmation.

Record only status codes, feature results, and app-visible errors. Never record credentials, refresh tokens, access tokens, private email bodies, or private calendar contents.

## Test evidence

- Record the Windows version, app version, destination application, selected audio sources, result, and any visible error.
- Do not include meeting content, credentials, API keys, or private documents in logs or screenshots.
- No live recording, Groq request, Google Docs paste, Google API call, real registry query, or MCP tool call should be performed by an automated test.
