<p align="center">
  <img src="app/onboarding/build/icon.png" alt="AHI" width="104" height="104">
</p>

<h1 align="center">AHI</h1>

<p align="center">
  <b>A small, thoughtful team of AI helpers that lives on your own computer.</b><br>
  You talk with them like people. They plan, write, design and keep track — with you.
</p>

<p align="center">
  <a href="#download"><b>Download</b></a> &nbsp;·&nbsp;
  <a href="#setting-up">See the setup</a> &nbsp;·&nbsp;
  <a href="#your-data">Your data</a>
</p>

<p align="center">
  <img src="docs/images/app-home.png" alt="The AHI home screen: the conversation with Michael on one side and Today, with what needs you, on the other" width="100%">
</p>

## What is AHI?

AHI is four AI agents, each with its own character, working together for you. They live in a calm app of their own on your computer. You can type, talk by voice, and — if you like — open AHI on your phone.

- **Michael** — your right hand. Plans, coordinates, keeps track, and brings the important decisions back to you.
- **Zali** — builds and fixes software and keeps your setup running.
- **Avi** — design: turns ideas into thoughtful visuals and products.
- **Miriam** — your personal assistant: your calendar, your documents, and a patient ear.

You can change how they talk to you; you can't change who they are.

## Download

Get **AHI Setup** from the **[latest release](../../releases/latest)** and pick the one file for your computer:

| Your computer | The file to download |
|---|---|
| **Mac with an Apple chip** (M1, M2, M3…) | the one ending in `mac-arm64.dmg` |
| **Mac with an Intel processor** | the one ending in `mac-x64.dmg` |
| **Windows** | the one ending in `win-x64.exe` |
| **Linux** | the one ending in `linux-x86_64.AppImage` |

Not sure which Mac you have? Apple menu → **About This Mac**: it says **Chip** (Apple) or **Processor** (Intel).

The `.blockmap` files and `ahi-skills.json` on the release page are for automatic updates — you don't need to download them.

> AHI Setup isn't code-signed yet, so your computer will ask before opening it the first time.
> **Mac:** open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway** (on older macOS, right-click AHI Setup and choose **Open**).
> **Windows:** choose **More info → Run anyway**.
> **Linux:** allow the file to run as a program (right-click → Properties), then open it.

## Setting up

Open AHI Setup and answer four screens. No terminal, no code. On your computer it takes about ten minutes, on a server of your own about half an hour, most of it waiting.

<p align="center">
  <a href="docs/videos/set-up-ahi.mp4">
    <img src="docs/images/setup-video-cover.png" alt="Set up AHI: a one-minute video, from the first click to hello" width="240">
  </a>
  <br>
  <a href="docs/videos/set-up-ahi.mp4"><b>▶ Watch the setup in one minute</b></a>
</p>

Or follow the four screens here:

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/setup-1-you.png" alt="The first screen: your name and your language"><br>
      <b>1. You.</b> Tell AHI your name, in English or Hebrew.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/setup-2-where.png" alt="The second screen: a server that is always on, or this computer"><br>
      <b>2. Where AHI lives.</b> On this computer, free, or on a small server of your own at Hostinger that is always on. You buy the server from Hostinger and pay them; AHI sets it up.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/setup-3-ais.png" alt="The third screen: connect Claude or Codex"><br>
      <b>3. Your AI.</b> Claude or Codex, either is enough. You sign in with your own account, in its maker's own program. AHI never sees your password.
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/setup-4-ready.png" alt="The last screen: Open AHI, and a copy of the key to your accounts"><br>
      <b>4. Ready.</b> Save a copy of the key to your accounts, then click <b>Open AHI</b>. On a server, point your phone's camera at the code and AHI opens there too.
    </td>
  </tr>
</table>

Closed it midway? It goes on where you were. If you prefer the longer way, **Set it up step by step instead** opens eight smaller steps. A voice and phone access through your own domain are there too, any time later: tray menu, **Setup…**.

Then just talk. Here is a morning with Michael:

<p align="center">
  <img src="docs/images/app-chat.png" alt="AHI on a phone: a conversation with Michael, Today, and the list of what is connected" width="100%">
</p>

<sub>Screenshots use sample data (a person named Alex).</sub>

## What you need

- **One AI account of your own: Claude, or a ChatGPT plan with Codex.** Either is enough. You sign in inside its maker's official tool, you pay its maker, and AHI keeps no copy of the sign-in. With both linked, you choose for each agent, inside the message box.
- **Optional:** an OpenAI, Cartesia, ElevenLabs or Google key for spoken replies and voice calls with any agent.
- **To have AHI always on:** a Hostinger account and one of their KVM servers. Take 8 GB of memory if you can; the browser for your agents needs at least 4.
- **Optional, if AHI lives on your computer:** a Cloudflare account and a domain, for a private address to open AHI from your phone.
- Nothing else is needed. The menus show only what is connected; **Settings → What is set up** is where you link more.

## Your data

Everything lives in one place: the folder you chose on your computer, or your own server. Your agents' memory, your documents and your settings are files you own. AHI sends a conversation to the model you connected only when you talk to an agent, and it never sends your key or your files anywhere else.

The agents' souls and library live in the hidden system folder (`AHI_OS`). They're readable files, nothing secret; to change how an agent works, ask Michael rather than editing them by hand.

## Good to know

- After setup, the app *is* AHI: open it from the Start menu, the desktop or the dock and it starts quietly and opens signed in. Setup appears again only from the tray menu (**Setup…**).
- Closing the window keeps AHI running in the tray (the menu bar on a Mac), so the browser and your phone keep working. AHI also starts when you log in; turn that off in the tray menu. **Quit AHI** in the tray menu really stops it.
- **The key to your accounts** locks the mail, banks and apps you connect. It is made when you set AHI up and kept at `.config/ahi/vault/vault.key` in your home folder, or in that of the user `ahi` on a server. To use the copy you saved, put it back there under that name.
- **Hold to talk (Mac and Windows):** hold a key, speak, let go. It lands in the chat as a voice note and the answer is spoken on that computer. It is off until you turn it on in the tray menu, **Hold to talk…**. It needs a voice service that can listen. See [docs/HOLD-TO-TALK.md](docs/HOLD-TO-TALK.md).
- If AHI can't start, the window says why in plain words, with **Retry**.
- **English or Hebrew:** pick the language in **Settings → Appearance** (or on setup's first screen). In Hebrew the whole app reads right to left, and the agents answer in Hebrew unless you write to them in another language.
- **Staying up to date:** open **Settings → Status**. AHI tells you when a newer release is out. New and improved skills install with **Update skills** (anything they replace is kept in `AHI_OS/skills/_backup/`); a newer AHI itself comes as a new AHI Setup from the same release page. Your folder and memory stay. On a server of your own, AHI cannot renew itself in this version yet.
- The agents run on Claude or Codex. Gemini can be linked, but agents cannot work on it in this version yet. With Codex alone, a few small helpers that are written for Claude stay quiet: the one-line notes on mail, drafted mail replies, a call told in short, and routines sorting themselves into categories. A line that needs Claude's own limits on an agent's tools (phone calls from outside) needs Claude too.
- **Updating from 0.2.7 or before?** AHI opens in its new design and shows you once where things moved. For two weeks you can go back to the old view: **Settings → Status → Use the old view**.

---

## For developers

How the repo is laid out, how to build the server, the web app and AHI Setup, how supervised builds (Linux) work, and how skills are versioned and published: **[docs/DEVELOPERS.md](docs/DEVELOPERS.md)**.

## License

See [LICENSE](LICENSE).
