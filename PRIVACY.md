# Privacy: what Bash AI sends, and where

Bash AI is Kinetic Scaling's internal AI assistant for Chrome. This page says what leaves your browser when you use it, and where it goes. It covers this build of the extension; the Command Center side is in the `kinetic-command-center` repository.

## What stays in your browser

- Your conversations, attachments, shortcuts, site settings and other settings are stored in your browser.
- Your logins and cookies for other sites never leave your browser through Bash AI.
- The values of password, payment-card and one-time-code fields on a page are hidden from the AI model.
- There are no AI provider keys in the browser. Bash AI keeps only your Command Center sign-in (a 12-hour access token and a 90-day refresh token) in the extension's storage.

## What goes to Command Center

Bash AI signs in with your Command Center account and sends everything through Command Center:

- **Model requests.** Your messages, attachments, and the content of the tabs it works in (including screenshots, for models that can see images) go to Command Center, which forwards them to the model's provider (Anthropic, OpenAI or xAI) with the company's key and streams the answer back. Page content is sent only while a task is running.
- **Command Center tools.** When Bash AI looks something up or changes something in Command Center (a client, a task, an SOP), the request goes to Command Center as you, limited to your role.
- **Chat history.** After each task, the conversation is saved in Command Center (Assistant → Bash AI chats), where you see your own and managers see everyone's. What is saved is what the panel showed: your messages, the answers, one short label per step, and file names. It never includes the text of pages, screenshots, or what was typed into a page. Command Center also adds saved chats to Bash AI's search, so you can find your earlier conversations.
- **Memories.** A fact you ask Bash AI to remember is saved in Command Center, the same place as the in-app assistant's memories, and can be removed on the Memories page.
- **Dictation and media.** Voice recordings for dictation, and requests to make an image or a video, go through Command Center to OpenAI or xAI. Recordings are not kept.
- **Ad videos.** When you ask Bash AI for an ad video, a short request goes to Command Center: the client, the ClickUp task id or the ad's script, the caption style, the voice and the sizes. Command Center saves it and passes it to the company's render machine, which makes the video; nothing is rendered in your browser. The Videos view then reads the job's progress and the finished files' links from Command Center. Before asking for one, Bash AI reads the client's approved scripts, ad rules, the caption styles and the approved voices from Command Center (which reads the client's Creative Production briefs and rule fields in ClickUp); nothing of it is stored in the extension beyond the conversation.
- **The company brief.** Bash AI reads a brief written for you from Command Center (systems, your role and ClickUp list, SOPs, the team's rules and memories) and puts it in the model's instructions.

## Page comments

When you press **Add comment** in the Comments view and click something on a page, or draw a rectangle or a circle on it, Bash AI saves in Command Center:

- **The comment**: your words, your name, the page's address and title, and when it was made.
- **Where it is pinned**: a description of the element you clicked (its kind, its label, its place in the page, the nearest heading and the text of the row or card around it) and a short piece of its own text, so the pin can find it again. Long numbers such as card numbers are replaced with "[hidden]", and what is typed into a field is never kept in this description.
- **One picture**: the part of the page the comment is on, with some of the page around it, as it was on your screen when you sent the comment. It shows whatever was on that part of the screen, including text typed there. Before it leaves your browser, password, card and one-time-code fields, payment frames and card numbers written in the page are painted over; this is best effort, and what is inside a frame from another site cannot be checked. The picture is shown under the comment, to you and to the teammates who can see the comment.

Every signed-in teammate who opens that page sees its pins. To know where to draw pins, Bash AI reads from Command Center a short list of the pages that have an open comment. It asks Command Center about a page only when you are on one of those pages or press Add comment there, so the addresses of the other pages you visit are not sent.

- **Send to a teammate.** The comments you pick show in that teammate's checklist, and Command Center tells them in a 1-on-1 Discord message.
- **Share link.** When you make a link for someone outside the company, your browser takes pictures of the pages with the picked pins on them, shows them to you first, and sends them to Command Center with the comments. Anyone with the link can see those pictures and comments, without signing in, for 30 days or until you turn the link off. The link also shows each picked comment's own picture. Check the pictures for anything that should not leave the company before you create the link.

## The meeting notetaker

When you press **Take notes only** in a Google Meet call (the Meeting view), Bash AI:

- **Reads Meet's own captions** for that call, which Google already makes for every Meet call, with each speaker's name. Bash AI asks for them the way Meet's CC button does; Meet's captions box stays off. On Meet pages, a small script notes Meet's caption channel when the page loads, but reads nothing until you press Take notes.
- **Records the Meet tab** (video, the call's sound, and your microphone if you allowed it) and sends it in pieces straight to Google Drive, into Command Center's "Bash AI Meeting Recordings" folder. Command Center shares the finished file with you only.
- **Transcribes the call's sound** through Command Center's transcription model, in 15-second clips, only while Meet's captions can't be read. The clips are not kept.
- **Posts a notice in the Meet chat**, from your account, that the call is being noted and recorded.
- **Posts in the Meet chat when asked.** When someone in the call says "Bash AI" and asks it to put something in the chat, the transcript so far goes to Claude through Command Center to write that message, and it is posted from your account, marked "Bash AI:". It uses only what was said in the meeting, never Command Center's data.
- **Saves the notes** (the transcript, an AI summary written by Claude through Command Center, and the recording's link) in Command Center as a Bash AI chat, which Bash AI's search reads.

## The voice agent

For a live voice conversation, Command Center gives the panel a secret that works for one minute. The panel then connects straight to the provider (xAI's Grok, or OpenAI), and your voice and its answers stream between your browser and the provider. Command Center does not receive the audio.

## No analytics

This build sends no usage data. Nanobrowser's anonymous daily count and usage counts are switched off (no analytics key is set), and the uninstall survey is removed.

## The providers

How Anthropic, OpenAI and xAI handle what they receive is governed by the company's agreements with them and their own policies.

## Your control

- Delete a conversation in the panel to remove it from your browser. Its copy in Command Center stays; ask a manager to remove it.
- Sign out in Settings → Command Center to remove your sign-in from the extension. Deactivating your Command Center account also stops Bash AI.
- Remove the extension to delete everything it stored in your browser.

## Questions

Ask Aaron (GitHub: RonotS).

Last updated: December 8, 2026
