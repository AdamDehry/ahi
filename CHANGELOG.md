# Changelog

## 0.3.0

**AHI has a new design.** Your conversation is always there, and everything else opens beside it: Today, Review, Work,
Routines, Money and Library. On a phone, the conversation is the first tab. It works in English and in Hebrew, on a phone,
a tablet and a computer.

- **Today** shows what needs you, what was done, and what is ahead.
- **Review** and questions come to you as cards. You answer with a tap, or in your own words.
- **Library** has every file in one place, with search over everything in AHI.
- **Routines** let an agent do something at a set time, or when something happens.
- **Agents ask before they act**, if you choose "Ask first". You set it for each conversation, with the model and the speed.
  In an app you connected, only what AHI has tested as looking runs by itself, today in Google Drive, Google Calendar,
  Notion and Todoist. Everything else there asks.
  A message an agent wants to send asks each time, also to the same person again. The one exception, when you let agents work
  without asking, is somebody you have emailed yourself from a Gmail account linked in AHI.
- **"Work without asking" now means it.** In a conversation set that way, reading, downloading, waiting and changing files run
  without a question. Money, messages and putting something live still ask.
- **One yes for a whole job.** Tell an agent in your own words to take a job all the way, and it can ask you once: a card
  names the exact places it may put this live and shows your words. Your yes covers only those places, for that agent, for
  three days unless the card says otherwise. You see every use in Review, and "Take it back" ends it.
- **Money, and a yes for a whole job, need a fingerprint (a passkey).** Add one in Settings, Approvals. Until you do, neither can be
  approved. A browser allows a passkey only at an https address, or at localhost on the computer AHI runs on; if AHI has a
  plain http address, AHI Setup can give it an https one under "Access anywhere".
- This check guards against ordinary mistakes, and does not hold back an agent that hides what it does. If the check breaks
  or takes too long, the step does not run. Two limits you should know:
  - **It does not read scripts.** When an agent writes a script to a file and then starts it, AHI does not see what the script
    does. With "Work without asking", such a script can send, pay or publish without a question.
  - **On Windows it needs Node.js and its own start file.** If one of the two is missing on the computer, a step may run
    without the question. On Mac and Linux it does not run then.
- **Codex.** If you link Codex, any agent can work on it. Gemini can be linked, but agents cannot work on it yet, so Gemini
  alone cannot run them.

The first time you open AHI after the update, one screen shows where things moved. **For two weeks you can go back to the
old view**, under Settings, Status. Both show the same messages and files, so you lose nothing by switching. After two
weeks the old view goes away. One thing in the old view is not as in 0.2.7: when an agent wants to send, pay, publish or do
anything else that needs your yes, it does not go ahead. One line tells you, and you can approve it in the new view.

**On a call you can say yes.** When an agent needs a yes while you are talking, the call asks you out loud and you can answer
in a few plain words, like "Yes, go ahead". Words that are not clearly a yes are asked again. Sending, paying, publishing and
deleting for good take a tap on the card, and so does what was too long to say in full. What needs your passkey still needs it. The words of the call read as a conversation, one button shows if you are
muted, and what was said stays in the chat after. Anybody in the room can say yes for you, so tap instead when you are not
alone.

**Hold to talk.** Hold a key on your computer, speak, and let go. What you said lands in the chat as a voice note, like one
from your phone, and the answer is spoken on that computer. It works over any program, without opening AHI.

- It is part of the AHI app for Mac and Windows; there is nothing else to download. On Linux it is not there yet.
- **It is off until you turn it on:** AHI's icon in the menu bar or by the clock, then **Hold to talk…**, or Settings, Calls
  and voice. There it asks for the microphone, and on a Mac for permission to notice the key, and says what is missing.
- On a Mac the key is Fn; on Windows it is Right Ctrl, because most Windows keyboards keep Fn to themselves. You can choose
  another one. A quick tap keeps its usual meaning.
- **The answer begins while AHI is still writing it.** Esc or the stop button ends it. The voice service makes such an answer
  twice, once to be heard at once and once for the note in the chat, so it costs twice as much there.
- Esc while you hold the key cancels. The microphone is open only while the key is held, and a small mark at the bottom of
  the screen shows it.
- If AHI cannot be reached, what you said is kept on the computer and goes when it can. If the answer cannot be played there,
  your phone gets the usual alert.
- It works with an AHI on the same computer and with one on a server. It needs a voice service that can listen (OpenAI or
  Cartesia).
- The computer has a key of its own to your AHI, which can only do this. It is listed in Settings, Devices, and you can sign
  it out there.

More in [docs/HOLD-TO-TALK.md](docs/HOLD-TO-TALK.md).

**You see what an agent is doing.** While it works, one line says what it is on. A tap shows every step, and the finished
message keeps them under "How I got here". A question says why it is asked.

**An agent can show you something.** Your main agent can open a file or a list beside the conversation, or offer a page you
open with a tap. It works when that agent runs on Claude, and only in the new design.

**How hard it thinks is your choice.** Next to the model, each conversation has a level, from the ones that model really has.
The two highest levels and the faster lane, which cost more, are for the owner only.

**Sound, video, pictures and pages open in AHI,** from the chat, from search and from Library. An address in a message opens
with one tap.

**Setting up is four screens.** Your name, where AHI lives, your AI, done. It is for new installs; an AHI you already have
updates as it always did and sees none of it. If you prefer the eight steps, one button brings them back.

**New: AHI can be always on.** In the second screen you can choose a small server of your own at Hostinger instead of your
computer. AHI then works day and night and opens on your phone from anywhere. You buy the server from Hostinger, on their
page, and pay them. AHI never buys, erases or changes a server that has anything on it: it sets up one new, empty one that
you point at, with a key you make for that and delete after. If something is slow or goes wrong it says what, keeps what
was done, and goes on or starts again. What it cannot do yet: move an AHI from your computer to a server, and update itself
on that server.

**A real browser for your agents, on a server.** It runs walled off from everything else, with its picture in the app. You
see what the agent does there and can take over. Whatever changes something on a site waits for your yes. On a server that
Setup made for you it puts itself in, and it is on. If that fails, everything else works, and Settings, Status says so with
one button to try again. It needs a server with 4 GB of memory, better 8. If AHI lives on your own computer you have no such
browser, and nothing in the app mentions it. On a Linux server of your own you can add it by hand: see
[docs/BROWSER.md](docs/BROWSER.md). It has no sound, camera or calls, and only the owner has it.

**A voice note is never lost.** If one could not be sent, AHI keeps it on your device through an update, a new sign-in or a
broken line, and says so.

**Money** counts every account once, has an owner for each account, and shows one total of what you have and owe. If the same
account comes in through two bank sign-ins, you are asked if it is the same one, and the total says so until you answer.
Another currency is shown as it is and stays out of the dollar total.

**One AI is enough.** Setup finishes with Claude alone or with Codex alone, and picks neither for you. You sign in to each in
its maker's own program, with your own account. With only Codex, some things are off: the one-line note on a
letter, the drafted reply, the short note about a call, sorting ideas and routines by themselves, the apps you connected, and
phone calls from outside. Gemini alone is not enough yet.

**A new icon, opening and sign-in page.** AHI is petrol green on cream, from AHI Setup to the app. In the light theme the
app's own buttons are petrol too. The dark theme is as it was. You stay signed in, and an app already on your phone keeps
working. Its icon and name change when your phone next refreshes them. On an iPhone they change only if you add AHI to
the Home Screen again. If you use more than one AHI, the owner can give this one its own name, under Settings, Devices,
"Name under the icon". Setup is light now too, with a dark mode at the bottom of the window.

**What moved:** Home is now Today. Builds are in Work. Documents and files are in Library. Finances are in Money. Settings,
Updates is now in Settings, Status. Your own file
categories are kept, but only the old view shows them.

**Updates keep everything.** Before an update changes anything AHI has saved, it makes a copy of it. Your messages, files,
agents, memory, settings, keys, connections, schedules, categories and clips are all still there after. If the new
version cannot start, AHI puts everything back as it was and opens version 0.2.7, which it carries with it. A power cut or a full disk in the
middle does not change that: AHI finishes the job the next time it opens. If you ever open your AHI folder with an older
AHI than the one that last used it, the older one does not start, and tells you to install the newer one.

**Your own settings have a home.** Settings you add by hand now live in your AHI folder, in `AHI_OS/state/server.env`,
where no update replaces them. On Windows, the ones you added to the old file in the app's folder move over by
themselves. A line left blank there switches that setting off.

**Menus show what you have.** A page or a model appears when what it needs is connected, and not before. Settings has a
new section, **What is set up**, with every AI and voice you can connect. What you connect shows up right away,
without a restart.

**Your accounts are locked with a key of your own.** Connected apps, your mail, your banks and the records of your accounts in
Money are kept locked, and Setup now makes the key for it on a new install. Its last screen lets you save a copy. Keep that
copy somewhere safe: if the computer or server is lost and you have no copy, you connect those accounts again, and the
records stay locked. Files and conversations do not need it. An AHI that updates from an earlier version gets no key by
itself, so if you never made one, those four stay hidden there. Bills, Calendar, Library and everything else work without it.

**If Claude signs you out, AHI says so.** A line above the message box says it and takes you to the sign-in. Before,
messages just failed.

**Connecting Codex works on a new setup.** Codex would not start its sign-in on a computer that never had it.

**Your recovery key is in Settings,** under Devices. It lets you back in if you lose every device. It is shown only after a
passkey check, and your devices with notifications are told. With no passkey yet, that page says where to find the key on the
computer AHI runs on. It also says how to change it, if someone else has seen it.

**Letting in another device asks for your passkey too.** Before Settings, Devices makes a code for a new device, it checks your
passkey if you have one. Without a passkey it works as before, and your other devices are told when the code is used.

**Longer work on a Claude plan.** An agent working on your Claude plan used to stop when one task passed $1.50. The limit
is now $10 per task. (If you turned on paid extra usage for your plan, long tasks can use it.) With an API key the limit
stays $1.50. You can raise or lower either one.

**Notifications.** Once your AHI has a secure address, each device can turn on notifications with nothing else to set up.

**On the phone,** the model and voice pickers in Settings fit the screen.

**On Windows, a few folder names do not work.** If the folder AHI is in has a backtick, or a dollar sign with a bracket or
another sign after it, in its name, AHI does not start there. It tells you to move it, and an update goes back to 0.2.7.

**One rare case to know.** If an earlier version was cut off during your very first Finish in setup, before AHI ever opened,
Finish now says that this folder has been used before and its sign-in file is missing. Only if AHI has never opened for
you: quit AHI, delete the file `AHI_OS/setup-handoff.json` in your AHI folder, open AHI again and press Finish. If AHI has
opened for you before, leave that file alone: put `AHI_OS/state` back from a backup, or ask for help.

## 0.2.7

There was no public 0.2.6: its fixes are all here, and this installs over it if you were given a copy.

**Pictures work on Windows.** A picture you send now shows in the chat and reaches the agent; before, Windows
showed an empty bubble and the agent never saw it. You can paste a screenshot straight into the message box, and
pasting a second one no longer replaces the first. If a picture is damaged, the agent tells you it couldn't
read it.

**Voice notes work on Windows.** Pressing play on an agent's voice note plays it. When one can't play, the chat says so
and you can press play again.

**Voice notes you send no longer hang on "Sending…".** If the connection stalls, AHI tries again. After three misses the
note shows Failed with a Retry button and keeps its place, and it is tried again when you next open the app.

**Long chats clear themselves.** In the desktop app, a conversation's working memory kept growing and was never cleared,
so after a while replies got slow or stopped. Every agent now starts fresh once a conversation gets too big. Your
messages stay in the chat, and agents still find earlier conversations through memory search.

**Agents answer in the language you see.** When the app opens in Hebrew because your computer is in Hebrew, the
agents now answer in Hebrew too, without a visit to Settings first.

**Safer updates on Windows.**
- After an update AHI opens as before. Looking around Setup without changing anything no longer sends you back
  through it.
- The installer never deletes your AHI folder, even when the app was once installed in the same place. The app's own
  folder is now fixed, so the two can't mix. If an old copy was installed for everyone on the computer and your AHI
  folder sits inside it or inside the app's own data folder, the installer stops, explains, and changes nothing.
- An old AHI still running in the tray is closed for you.

**Files.** Uploading a file with a name you already have keeps both.

**After updating.** Settings you added by hand to the `.env` file inside the app's install folder are replaced by the update:
keep a copy and add them again. A voice call in progress during the update starts a new conversation.

**Skills.** New: windows-safe-paths, instant-screens-next-supabase, read-only-real-data-preview,
transactional-email-threading, logo-grid-plates, redesign-theme-bridge and docker-app-without-root. Improved:
avi-studio (ad campaigns), avi-video-pipeline, headless-browser-on-vps and oom-safe-test-runs.

## 0.2.5

**AHI speaks Hebrew.** A new **Settings → Language** switches the whole of AHI between English and עברית at
once, with no reload: chat, every page and setting, the sign-in, setup, and the desktop app's start screen, tray
menu and messages. Setup's first screen offers the choice too, and starts in Hebrew when your computer's
language is Hebrew. Your choice is saved with your account, so a new phone or browser opens in it.

**Right to left, properly.** In Hebrew the menu sits on the right, back and forward arrows and the send button
point the other way, and your messages and the agent's swap sides the way WhatsApp does. Names, numbers, links,
code and file names keep reading left to right inside Hebrew sentences. In either language, every message
reads in its own direction, paragraph by paragraph, and so does the message box as you type.

**Agents answer in your language.** When you choose Hebrew, the agents answer in Hebrew, and switch when you
write to them in another language. In English nothing changes.

**Voice in Hebrew where your setup can.** Calls listen and speak in the language of the person calling. With an
OpenAI key, calls understand spoken Hebrew (Cartesia's live listener hears English only). Google recognition
listens in Hebrew. Cartesia speaks each reply in the language it is written in. Settings → Language tells you
plainly what your voice setup can do in Hebrew; calls keep working either way.

**Still in English:** some error messages that come from the server itself, remote-access pairing errors and the
terminal sign-in prompt.

**Skills.** New: rtl-language-switch (make an app switchable to Hebrew or another right-to-left language).

## 0.2.4

**One app called AHI.** After setup, opening the app *is* opening AHI: it starts quietly and shows AHI in its
own window, already signed in, instead of the setup screens and a browser tab. Setup appears only the first
time, or from the tray menu. The app, its window, the Start menu entry and the desktop shortcut are all named AHI.
Your saved setup, folder and sign-ins carry over when you install this over 0.2.3.

**AHI keeps running.** Closing the window leaves AHI running in the tray (the menu bar on a Mac), so the browser
and your phone keep working. AHI starts by itself when you log in; turn that off in the tray menu. **Quit AHI**
in the tray menu really stops it, cleanly. Opening AHI a second time brings up the window that is already open.

**When AHI can't start, it says why.** The window shows the reason in plain words with **Retry**, and the reason
is written to AHI's log. A lock left behind by an AHI that was shut down abruptly is cleared and the start tried
once more by itself.

**Windows fixes.**
- AHI no longer tries to write its settings into the Program Files folder. On Windows that failed on every
  start, which switched off memory search between conversations and the agents' permission to run their skills.
  The settings now live in your AHI folder, and folder names with spaces (like "My AI") work.
- The installer adds AHI to the Start menu on every install and update.

**Safer sign-in.** Before the app hands AHI your key, the server on AHI's port has to prove it is your own AHI,
using a check only your AHI can answer; the key itself is never sent to anything that hasn't passed it. A failed
or slow sign-in shows on the start screen with Retry, never as a signed-out window.

**After updating from 0.2.3.** Delete any Startup shortcut you made by hand (AHI starts at login by itself now).
If you installed AHI from the browser as a web app, you can uninstall that copy: the AHI app opens signed in. It
still works if you keep it, because AHI stays running.

**Skills.** New: wordmark-social-icon (turn a site's text logo into a matching square social profile icon) and
zero-dep-pdf-sheet (print-quality PDFs from Node with no dependencies). headless-browser-on-vps 1.5.0: drive a
real Electron desktop app headless on a server. safe-shell-hygiene 1.0.1.

## 0.2.3

**The builder is now Zali.** The builder agent is renamed from Tzali to Zali, because the old name is
hard to say to voice dictation and hard to hear. Same agent, same role. Existing installs migrate on
their own the first time the server starts: folders, files and settings keys that use the old name are
renamed once, nothing is overwritten or deleted, and old environment variable names and briefs still work.

**Better on a phone.**
- Home fits the screen and never scrolls sideways.
- A banner you dismiss stays dismissed, after a refresh and across tabs, until there is a new question.
  Marking a notification as seen dismisses its banner too.
- An open conversation takes the whole screen, with Back at the top left and the message box at the bottom.
  Banners no longer cover a chat or the top of a page.
- Pictures in a chat are sharp, sit in tidy fixed tiles, and a long page shows its top instead of a thin strip.
- Voice notes are a clean player with no outline or bubble around them.
- The picture viewer opens full screen above everything: swipe on a phone, arrows on a computer,
  Save, and Show in chat.
- Shared media is a square thumbnail grid that opens the viewer, and shows "Loading..." instead of "0 items".

**Setup.** The installers are now named with the release version (they said 0.1.0 before), and a release
refuses to build if the app, web app, Setup app and skills disagree on the version.

**Skills.** headless-browser-on-vps 1.4.0: render real components and the whole web app with demo data in
a throwaway harness, and measure before/after instead of eyeballing.
