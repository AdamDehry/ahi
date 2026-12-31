# Hold to talk

Hold a key, speak, and let go. What you said lands in the chat as a voice note, and the answer is spoken on that computer. You can do it from any program, without opening AHI.

It is part of the AHI app for Mac and Windows. There is nothing else to download. On Linux it is not there yet.

## Turn it on

It is off until you turn it on.

1. Click AHI's icon, in the menu bar on a Mac or by the clock on Windows, and choose **Hold to talk…**. If AHI runs on this computer, **Settings → Calls and voice → Hold to talk** opens the same window.
2. Turn on the switch.
3. Allow what it asks for:
   - **The microphone.**
   - **On a Mac, Input Monitoring.** That is how macOS lets a program notice a key while another program is in front. AHI only notices keys like Fn and Option. What you type never reaches it.
4. If it says a voice service is missing, add a key for OpenAI or Cartesia. AHI needs one to turn your words into text.

The window shows what is ready and what is missing.

**If your AHI is on a server** that you set up from this app, it connects by itself. For any other AHI, type its address and a code. You get the code in AHI itself: **Settings → Devices → Give another device its own access**.

## Use it

| | |
|---|---|
| Hold the key and speak | A small mark at the bottom of the screen says **Listening**. |
| Let go | It is sent, and the mark says so. |
| Press Esc while you hold | Nothing is sent and nothing is kept. |
| Press Esc during an answer, or the stop button on the mark | The answer stops. |
| Hold the key during an answer | The answer stops and AHI listens. |
| Tap the key quickly | Nothing. The key keeps its usual meaning. |

The key is **Fn** on a Mac and **Right Ctrl** on Windows, where most keyboards keep Fn to themselves. You can choose another one in the window.

One note can be up to 15 minutes long.

The answer begins while AHI is still writing it, so you do not wait for all of it. This works when the agent speaks with ElevenLabs, Cartesia or Gemini. With another voice you hear the answer once it is finished. The chat keeps a voice note of it too, so an answer you hear this way is made by the voice service twice, and costs twice as much there.

Esc belongs to AHI only while you hold the key or an answer is sounding. At any other time it works as always in the program you are in.

## When something is in the way

- **AHI cannot be reached.** What you said is kept on the computer and goes when it can.
- **It was cut off,** because the computer went to sleep, the microphone was unplugged or the disk was full. It is kept and not sent. The window lists it, and you choose to send or delete it.
- **The answer breaks off,** because the connection or the voice service did. The finished one is played from its beginning.
- **A call in AHI begins, or you lock the computer, during an answer.** The answer stops. It is in the chat, and your phone gets the usual alert.
- **The answer cannot be played,** or on a Mac the sound is off. Your phone gets the usual alert, and the answer is in the chat.
- **On a Mac, it stopped after an update.** Open the window. If it says a permission is missing although AHI is on in the list, remove AHI from the list with the minus button and add it again.
- **On Windows, nothing happens over one program.** Windows may hide keys from AHI while a program that runs as administrator is in front.

## What it can and cannot do

The microphone is open only while you hold the key. The mark shows it.

The computer has a key of its own to your AHI. That key can send voice notes and play their answers. It cannot read your chats or your files. It is in **Settings → Devices**, and signing it out there turns hold to talk off. Turning it off in the window signs it out too.
