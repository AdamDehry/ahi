---
name: chat-send-path-speed
description: Make sending in a chat web app (typed messages and voice notes) feel instant and never lose or double a message, and prove it with before/after numbers from a real browser against an isolated server — client outbox on the device, server that stores once per client id, status events, voice notes shown before they are transcribed, long audio transcribed in pieces, audio uploaded and transcribed while it is still being recorded, and a streamed reply restored after the app is closed or reconnects. Use when "send feels slow", a voice note takes seconds to appear, messages double on a bad connection, a reply in progress vanishes on reopen, or before a messaging rework. Not for model response time, and not for page-load speed of a server-rendered app (see instant-screens-next-supabase).
version: 1.3.1
category: code-quality
private: false
last_verified: 2026-12-27
verified_by: zali
---

# chat-send-path-speed

Show it and save it on the device first; make the server safe to retry; only then worry about milliseconds.

## When to use

- A sent message or voice note takes seconds to appear, or the send button locks.
- A retry on a bad connection produces two copies, or closing the app loses a message.
- You need honest before/after numbers for a messaging change.

## Steps

1. **Measure in a real browser against an isolated server** (own port, own state, stand-ins for the model and
   for transcription, no live keys). Record, on the page's own clock from the tap: shown in the thread, saved
   on the device, accepted by the server, first word of the reply. Wrap `fetch` and `WebSocket` in an init
   script and watch the DOM with a MutationObserver; read it all back in one `evaluate`.
2. **Two profiles.** Desktop as is; phone = processor slowed 4x plus latency and a capped uplink. A loopback
   test with no latency hides every round trip, so the phone column is the one that counts.
3. **Calibrate the stand-ins from the real service.** Time the real transcriber at three or four lengths and make
   the stand-in wait that long (a linear fit held: about 0.3 s + 19 ms per second of audio). Size the test
   recordings like a real one: record a few seconds with the browser's own recorder and read bytes per second.
4. **Fake the microphone, not the upload.** Replace `MediaRecorder` and `getUserMedia` in the init script with a
   stub that hands over a prepared file on stop; the app's real send path then runs unchanged.
5. **Safety cases with route interception, not "offline" mode** (browser offline emulation let a loopback request
   through): answer lost on the way back (let the request reach the server, abort the response), no connection
   (abort the request), closed before it left (never fulfil, close the page). Count stored copies after each.
6. **The fixes, in the order they paid:**
   - Client: write the message to the device in the same step that shows it; keep it until the server confirms.
   - Server: store once per client message id (look the id up before storing; share one in-flight job for a
     repeat that arrives mid-way). This is what makes a durable client outbox safe.
   - Status: one event when the turn actually starts ("has it"), and on reconnect the list of turns still held.
   - Voice: show the local recording as the bubble at once; on the server save and broadcast before
     transcribing; repackage Opus instead of re-encoding (`-c:a copy`, 0.2 s vs 3.4 s for 3 minutes); record at
     a speech bitrate (the browser default is about 128 kbps); cut long audio at pauses near every 30 s and
     transcribe the pieces side by side.
7. **Run the old client against the new server** (serve the old build's web files from a tree with the new
   server code) so an app copy still open on a phone is proven not to break.
8. **Re-measure both sides in the same hour** and generate the tables from the raw JSON with a script.

## Sending audio while it is still being recorded

Do this only after the steps above: it is a head start on top of a send path that is already safe.

1. **The whole recording stays the device's.** Build and save it exactly as before and keep it until the
   server confirms the note. The early upload may fail in any way and the note still goes the old way, under
   the same client id, which the server stores once.
2. **Byte offsets, not sequence numbers.** Each request says "these bytes start at offset N of the
   recording". The server appends only when N is exactly what it holds, and otherwise answers how much it
   holds; the client sends again from there. What the server holds is then always a true beginning of the
   recording, and a restart or a lost request heals itself. Send = one request carrying the last bytes and
   the total length; it is taken only if the total matches, else refused and the client uploads the whole.
3. **Hold unsent audio in memory only**, apart from everything that stores, shows, journals or logs. Delete
   zeroes it, cancels work in flight and remembers the id so a late slice cannot bring it back. A recording
   nobody sent or deleted is wiped after a short silence from the client (a keepalive while paused). The
   client writes a delete down before sending it, and resends it on reconnect, so an offline delete lands.
4. **Cut a growing recording with ffmpeg over pipes** (nothing touches the disk): a browser's WebM and an
   iPhone's fragmented MP4 can both be read from any beginning of the file. `-i pipe:0 -ss <cut> -c:a copy
   -f ogg pipe:1` gives everything after the last cut; "File ended prematurely" on stderr with exit 0 is
   normal. Swallow EPIPE on stdin: ffmpeg stops reading once it has what `-t` asked for.
5. **The client's clock says when to look; the audio says where to cut.** Trigger on the client's recorded
   time, then measure the audio that actually arrived and wait for more if it is short.
6. **Cut by the same rule as a finished file, including the last piece**, and assert it: a test that feeds
   several lengths both ways with a stand-in transcriber that returns each piece's length. Then the words
   cannot differ, and you do not have to argue accuracy.
7. **Say plainly what leaves before Send**: which provider hears the audio early, from what length on, what
   their published retention is, and that deleting on your side does not delete on theirs. Give a switch
   that keeps the audio on your server until Send.

## Restoring a reply that is being streamed

- **The server keeps the text it has sent** for each running reply (start, chunks, tool calls, end) until
  the reply is stored in the thread, and sends it to its owner only, in the frame every (re)connect starts
  with. Send that frame and register the socket for live events in the same tick, and there is no gap and
  no overlap between the restored text and the next chunk.
- **Chunks carry their place** (the offset in the text where they belong) and the client writes them there
  instead of adding to the end. A chunk that arrives twice then changes nothing, which also retires the
  "the finished message arrives again whole" problem for that client. Older clients ignore the field.
- Hold the finished text until the reply is actually stored: a spoken reply lands seconds after its last
  word, and a reopen in that gap should not show an empty screen.
- Measure it in a browser by sampling the text on screen after coming back and asserting that every sample
  is the start of the next one and of the final reply.

## Gotchas

- An installed app reloads itself once when its service worker takes control: wait for the controller before
  measuring, or the first `evaluate` dies with "execution context was destroyed".
- A prototype's timing must include every step. A "1.3 s" piece-transcription figure left out 0.7 s of pause
  finding; check the shipped code against the real service before quoting it.
- Finding pauses by decoding the whole file costs more than it saves. Decode only a few seconds around each
  cut point, each window in its own process at once (0.1 s vs 0.7 s).
- `ffmpeg -f segment -c copy` pieces keep the original clock unless `-reset_timestamps 1`; a length probe then
  reads the end time, not the piece's length.
- Do not confirm the client's copy of a voice note on the server's first echo if transcription is still
  running: confirm when the words are in, so a failure or restart mid-way is simply sent again and resumed.
- A new client must tolerate an old server: hold messages restored from the device until the history frame
  shows whether they already arrived, then send only the ones that did not.
- Data a page holds between visits is per user: empty it on sign-out as well as on a change of user, and never
  hold anything behind its own lock (a vault).
- "Settled" (no request in flight) is not "shown". Measure the last time the screen changed; a refresh that
  brings back the same data should change nothing.

- A test file made by ffmpeg has 20 ms audio packets; a browser's recorder writes 60 ms ones. Work that
  scales per packet (repackaging, cutting) measures about three times slower on the made-up file: record one
  real file with the browser's own recorder (`--use-file-for-fake-audio-capture=<wav>`) and measure both.
- A real-time recorder stand-in (a slice every 250 ms) is needed once the app uploads while recording; the
  whole file at stop measures the old path only. A 3-minute note then takes 3 minutes per run.
- The provider's client retries by itself (two more tries with a pause). A test that makes the stand-in fail
  and then succeed must wait out those retries, or the "failure" quietly succeeds.
- The test runner's fake clock starts at zero unless told otherwise; code that compares with "the last time"
  then waits a whole interval before its first action. Start the fake clock at a real date.
- Two repackaged copies of one recording are never byte-identical (the container writes a random stream
  number): compare length and duration.
- A request sent with `keepalive` as a page closes cannot be blocked by the browser test's route
  interception, and a crashed page never answers the command that crashed it: to test "the app died",
  crash the page without awaiting it and ask the server from outside the browser.
- Two requests for the same note that can each refuse the other must not share one in-flight slot: decide
  and hand over synchronously, then join.

## What a second review caught (sending while recording, restoring a reply)

- **A delete is a promise: make it depend on nothing.** Hold it in memory whether or not the device will
  write it down, send each one on its own (never a queue one hung request can block), give every request
  a deadline, retry on a timer as well as on reconnect, and send what is owed the moment the sign-in is
  confirmed.
- **Give Send a deadline too**, then fall back to the whole upload under the same id; the server's
  store-once rule makes a Send that did land and the fallback one note.
- **Only a failure after the server has the note is final.** Have the server say in its answer whether it
  took the note in; treat every other refusal as "nothing was sent" and fall back.
- **An id that is over stays over**: a sent recording's id is refused afterwards exactly like a deleted
  one, or a late slice starts a new held recording. Bound that list per user.
- **Compare bytes that arrive twice** with what is held; if they differ, wipe and refuse so the whole
  upload takes over.
- **Count a body while reading it**; the declared length proves nothing and may be missing.
- **Do not detect a repeated message by comparing text** ("ha", "ha" is two pieces). Mark a finished
  message where it is produced (its id and block), skip the same id arriving again at the source, and have
  the keeper place a marked block where it already is.
- **Write a placed chunk over its own length only**, keeping what follows.
- **Know what "final text" is**: a turn's result may be its last message alone, shorter than what was
  streamed around a tool call. Make the restored copy do at the end exactly what an open client does.

## What the review caught (do these from the start)

- **The server owns a message from the moment a client can believe it does.** An older client deleted its
  recording on the first echo; echoing before the work is finished made the server the only holder. So: retry
  the unfinished step on the server (bounded), pick up unfinished records at start-up from what was saved,
  and end in an honest failed state the thread shows. Test it by killing a real isolated server mid-step.
- **Disk first, then memory.** If the in-memory thread is updated before the write and the disk is full, the
  retry finds the memory copy, answers "duplicate" and the turn never starts. Build the new list, write it,
  then publish it to the cache.
- **Show from the remembered user, send only for the confirmed one.** Opening the screen from a remembered
  sign-in is fine; sending kept messages or recordings must wait for the server to confirm who is signed in,
  and a different user must start clean (threads, drafts, statuses, held page data, local audio links).
- **Drop late answers.** A request that set out before a sign-out must not write into the next user's page
  store: stamp requests with a generation and compare before keeping or showing.
- **One stored record per unsent message**, not one list: two tabs then cannot overwrite each other.
- **Bound fan-out by the worst upload, not the typical one.** 25 MB of speech is about 100 minutes: cap
  concurrent processes and provider calls gateway-wide and give every external call a deadline.
- **Reserve the place in line when the message is stored**, and let slow preparation (transcription) happen
  inside that slot, so a quick follow-up is answered after it and Stop reaches it.
- **Replies name what they answer.** Clearing "the agent's current status" on any reply clears the wrong
  message once turns overlap.
- **Cut only at a pause.** No pause near a cut point means no cut there.
- **A stop has to be remembered where a restart will look.** A turn stopped while its input is still being
  prepared must leave no journal entry behind and must be marked on the stored message, or start-up answers
  it. Do not let Steer cut a turn whose input is not in yet.
- **A confirmed sign-in does not stay confirmed.** The cookie is shared by every tab: send the expected user
  id with each write and have the server refuse a mismatch before storing; the client keeps the message and
  re-checks the session.
- **A fix's test must fail on the commit before it.** Extract that commit to a scratch folder, link
  `node_modules`, copy the new test in, run it.
- A reply made with speech lands seconds after its turn ends: tests that count replies must wait for them and
  compare thread (time) order, not arrival order.

## Related skills

- `oom-safe-test-runs` — capped builds and test runs on a shared box.
- `headless-browser-on-vps` — the browser itself.
- `simplify-pass` — the last step before review.
