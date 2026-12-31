---
name: walled-browser-without-root
description: Run a real Chrome (or any program that eats untrusted input) on an Ubuntu server inside its own user, process, network and disk room with NO sudo and its own sandbox still ON, give it one guarded way out, stream its picture to a web app and let an agent press and type in it — plus how to prove each wall by attacking it and by taking it away. Use when a build needs strange web pages opened server-side, an agent driving a site while the owner watches, or a sandbox where `unshare`/bubblewrap/`--no-sandbox` is the tempting shortcut. Not for screenshots of our own pages (headless-browser-on-vps) or for driving the owner's own Chrome (browser-control).
version: 1.3.1
category: ops-infra
private: false
last_verified: 2026-12-29
verified_by: zali
---

# walled-browser-without-root

The page never reaches the owner's device or the app. Only pictures come out, only his hands go in.

## The room, without root

1. `unshare -Ur true` fails on Ubuntu 24.04 (AppArmor `apparmor_restrict_unprivileged_userns=1`). Look in
   `/etc/apparmor.d` for a program that IS allowed. `rootlesskit` (package docker-ce-rootless-extras) is made for this.
   Never borrow another program's profile (`aa-exec -p chrome`), never `--no-sandbox`.
2. `rootlesskit --net=none --pidns --ipcns --utsns --cgroupns --state-dir=<run>/rk python3 jail.py inside …`.
   It wants `newuidmap`/`newgidmap`. If they are missing, put two small shell stand-ins first in PATH that write the
   one mapping needing no privilege: `0 <own uid> 1` (and `deny` to setgroups before the gid map).
3. Inside: tmpfs root, bind only libraries, fonts, the engine (read-only), one profile and one downloads folder
   (nodev, noexec). `pivot_root`, detach the old root, remount read-only. Then a second user namespace so the
   browser holds no rights over its own room, NO_NEW_PRIVS and a seccomp filter around it.
   Chrome's own sandbox still works inside, because it may make its own namespaces there.
4. Bind mounts need a second `mount` call (REMOUNT|BIND) for their flags. One call ignores them silently.
5. Start the whole thing with `systemd-run --user --scope -p MemoryMax=… -p MemorySwapMax=0 -p TasksMax=…
   -p OOMPolicy=continue`: a page that eats memory dies alone and the browser lives.
6. Before a page opens, look from OUTSIDE at each renderer in `/proc`: other net, user and pid namespace,
   `Seccomp: 2`, `NoNewPrivs: 1`, no `--no-sandbox`. If anything is missing, end it.

7. Close every descriptor the parent had before the room starts: `close_range(3, 0xFFFFFFFF, 0)` (syscall 436 from
   Python). `os.closerange(5, 256)` lets number 700 through.
8. The run folder, profile and downloads are writable by a browser that may be broken into. Before you delete there,
   wait for the LAST process (`cgroup.events` says `populated 0`; `cgroup.kill` ends the rest). Any other read error
   is no proof of an end; only ENOENT with the parent folder still there is. Tell the host nothing before you have seen
   it in its group. To hand out a file: open once with O_NOFOLLOW|O_NONBLOCK, `fstat` that handle, stream that same
   handle. Clear the folder with `find`/`rm` and a time limit: `readdir` on a million names stops your own server.
9. A new engine build becomes the used one only after `ldd` answered and it ran once in this very room.
   Chrome for Testing has no published signature: Google over https, `redirect: "error"`, is the source.

## The one door

- `--net=none`, and a proxy on a unix socket. The proxy looks the name up, drops every address that is not public,
  **connects to the address it just checked**, and checks `remoteAddress` again. One lookup, so a name cannot change its answer.
- Add `--proxy-bypass-list=<-loopback>` or Chrome goes round the proxy for localhost.
- Give live lines a door of their own: `--proxy-server=http=127.0.0.1:A;https=127.0.0.1:A;socks=http://127.0.0.1:B`
  sends every ws/wss tunnel to B and nothing else.
- On A let a tunnel through only if its first TLS record is a hello that offers `http/1.1`. A call relay
  (`turn:`/`turns:` over tcp) asks for a tunnel too, passes `disable_non_proxied_udp`, and carries the page's words out.
- Refuse the server's own public addresses and every name of your own app. An agent inside a signed-in copy could
  approve its own questions.

## The line to the browser

- `--remote-debugging-pipe` over fds 3/4 on a unix socket. No port exists. Do not use `Runtime.enable`: pages notice it.
- A helper in an isolated world (`Page.createIsolatedWorld`) sees the page; the page cannot see it.
- `Page.startScreencast` that falls together with a navigation is lost without a word. Watch for the first frame and start it again.
- Screencast frames are 1x. For a sharp picture take `Page.captureScreenshot` once the page rests.
- End with `Browser.close` and wait (about 40 ms), else the sign-ins of the last half minute are gone.

### What DevTools really does (found by trying, Chrome 159)

- `--site-per-process`, or a stranger's frame shares the page's process and cannot be watched by itself. It costs:
  a news page full of ads is 25 processes, 330 threads, 400 to 600 MB. Six pages want 2.4 GB and TasksMax 1500.
- `Target.setAutoAttach` with `waitForDebuggerOnStart` holds workers as well: attach to them and let them go
  (`Runtime.runIfWaitingForDebugger`), or the page waits for its own worker for ever.
- A page session's `Fetch.enable` sees the page, its same-process frames and its dedicated workers. Shared and service
  workers need their own session with `Fetch.enable` from birth; later is too late.
- Live lines (web sockets) are no requests. `Network.emulateNetworkConditionsByRule` with `ws://*:*/*`, `wss://*:*/*`
  and an upload of 1e-9 holds what goes out and lets in what comes. **It lets all of it go when the session ends**: a
  window that closes itself, a stranger's frame that goes on, your own `Target.closeTarget`. So hold it at the proxy
  too: on `Network.webSocketFrameSent` stop that line, and before the proxy passes anything on a live line do one round
  trip to the browser (`Browser.getVersion`), so every event from before has been heard. No waiting time to guess.
- A window opened with `noopener` to another site has NO process until it is let go. Commands the browser answers
  itself (Fetch.enable, setAutoAttach) work before; everything else must be queued first and awaited after.
- `DOM.getBoxModel` measures from the outermost frame of that PROCESS, not from the frame the thing lies in.
- `document.open()` takes your listeners away in an isolated world too, and a new page in a window that was there
  does not reach the old ones. Check with an event of your own and put them back; a MutationObserver on the document survives.
- **Never address a world by its `executionContextId` for longer than one answer.** Each process counts its own, and
  Chrome holds orders back while another site's page is on its way, then hands them to the NEW page: the same number is
  another world there, the page's own too. Ask once for the helper object (`Runtime.evaluate`), check with a second
  `createIsolatedWorld` that the number still stands, then use its `objectId` with `Runtime.callFunctionOn`. A list of
  "worlds that have their binding" kept by number misses every third page.
- A news page holds 60 frames. Read few, those on the screen first, or the pop-up over the page is not among them.
- `body { height: 100% }` is common: the box ends after one screen, its content does not. Judge by `scrollHeight`.
- `Page.addScriptToEvaluateOnNewDocument` with `runImmediately` reaches every document of a process, also ones that
  come. It can run twice and late, so what it sets must not overwrite (`??=`).
- `Page.frameNavigated` carries `domainAndRegistry`: Chrome's own public-suffix answer. No list to ship.

## An agent's hands

- Decide what needs a yes from the control, its form and the request as it leaves (`Fetch.requestPaused`), never from
  what the page says. Hold everything one press sets off, ask once with every kind and place in it.
- He gets the page only once EVERY part of it is watched, and the watch stands until he gives it back, not for some
  seconds after a step. Commands that carry safety are awaited and strict; a helper that swallows errors is for the rest.
- A yes = that step + that kind + the places he was shown + that agent + that hand-over. Not a weight.
- A yes is never kept for later. Two orders at one address look the same from outside, so when the step stops waiting
  (time, end of the turn, restart) its question goes away, a late tap does nothing, and the agent is told to look again.
- Everything a page made goes inside the fence: title, address, dialog text, file names, and the page's words in errors.
  DevTools' own error texts can hold them too: say one fixed sentence. The helper in the page throws codes, not sentences.
- For the time of a press every OTHER frame swallows it, or a stranger's frame slides under it. Tell all, then arm the
  target last, and only press if no frame came meanwhile. One that cannot be told: no press.
- Pick from a list by `option.label` and set `selectedIndex`. The value behind it can belong to another choice.
  Cover, cut and compare each label by itself: joined to one text and split again, one label with a line break moves all
  that follow. A label longer than what you keep of it is not picked, or two that begin alike become one.
- A control's number means nothing without the number of the look it came from. Send both with every order, refuse when
  the page was looked at again since, and let looks and steps wait in ONE line, or a look slips in between judging and pressing.
- Check the hand-over again after EVERY wait, also after the page's answer to your last question before you act.
- Other doors to a yes count too: when the app learns to take answers by voice, or in bulk, a deed on a stranger's page
  has to say by itself that it needs his hand. Look for this at every merge.
- A page's own confirm is always asked with its words. Do not try to match it to an earlier yes.
- A step carries the number of the hand-over it was ordered in, taken when the order comes in, not when its turn comes.
- Before each letter ask the field whether it still has the cursor. Pages move it, and the rest of the text follows.
- Ad, counting and robot-guard traffic must pass by list, or one press on a news page asks dozens of times.
- Compare the control again **after the pointer is on it**: "Following" becomes "Unfollow" under the mouse.
- Check "did he take it back" before every single event, also between two letters.
- A password can come back on a later page, in a title, in a link, in the address. Keep a one-way number of it and blank it everywhere.

## Clearing a folder a hostile page filled

Do it in a program (`find`, `rm`) with a time limit, started `detached`, and on timeout kill the GROUP (`kill(-pid)`).
Killing only the program leaves its children deleting while the folder is in use again. Give the group a pipe and wait
for the pipe to close: that is the last one gone. Ended from outside, by any signal, is a failure and not "cleared".

## Prove it

- For each wall: attack it, then take the wall away once and see the same attack arrive.
- Then sabotage: copy the tree, remove one defence, run its test, demand red. Check first that each row still matches
  the code exactly once, and that a skipped test does not count as green. In this build it found a test that
  never checked its own claim (and the claim was false) and one that covered half of what it said.
- Run the whole test file in one process as well as in parts, and start each test with no page, request or question of
  the one before. Two test pages of the same name overwrite each other without a word.
- Two layers that cover each other make a sabotage row stay green. Test each layer by itself, then both together.
- Drive real sites (nothing signed into, no form sent): made-up pages never show 47 questions in one press.

## Numbers seen

With every site in a process of its own: one small page 142 MB; three real sites 309 MB; plus NPR 840 MB; six pages, five
of them heavy news, 2,258 MB and 646 processes and threads. Up to 2.5 cores while a heavy page opens, half a core while
its ads run. Wheel to moved picture 30 ms. Gateway beside it: 9 ms, slowest 31. Measure on a calm server: with other
builds at load 50 the same page took ten times as long, which looks just like a bug of your own.
Twelve real sites read by an agent, 70 steps: 2 questions.

## Related skills

`oom-safe-test-runs`, `docker-app-without-root`, `headless-browser-on-vps`, `browser-control`.
