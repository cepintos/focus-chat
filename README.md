<h1 align="center">Focus Chat</h1>

<p align="center"><strong>Ask in the margins. Keep the answer worth rereading.</strong></p>
<p align="center">A local chat app for Codex, Claude Code and custom command-line agents.</p>
<p align="center"><a href="#quick-start">Quick start</a> &nbsp;·&nbsp; <a href="#from-question-to-edit">How it works</a> &nbsp;·&nbsp; <a href="#interactive-charts">Interactive charts</a> &nbsp;·&nbsp; <a href="#version-history">Version history</a> &nbsp;·&nbsp; <a href="#your-data">Your data</a></p>

![A sentence about the Moon highlighted in the main chat, with a follow-up about orbital motion in the margin](assets/ask.png)

## From question to edit

> “The Moon is falling toward Earth.”<br>
> *If it’s falling, why isn’t it getting closer?*

Select the sentence and click **Ask about this**. Explore the question beside the answer, right where it came up. Pause the discussion whenever you like and pick it up from the **Outline**.

<table>
<tr>
<td width="56%" valign="middle">

### Bring the insight back

Choose an edit type, then click **Propose edit**.

- **Rewrite** the sentence for clarity.
- **Expand** the idea in a new paragraph.
- **Footnote** a detail for curious readers.

Edit the wording yourself, ask for another pass, or reject the suggestion. The original stays intact until you click **Accept**.

</td>
<td width="44%"><img src="assets/review.png" width="343" alt="Reviewing a proposed rewrite that explains how gravity bends the Moon’s path"></td>
</tr>
</table>

## Interactive charts

Ask in **Chat** or in the margin with **Ask**. Try this in a new conversation.

> Plot the time it takes a satellite to orbit Earth. Add a slider for the radius of a circular orbit and update the period in hours as I drag it.

![A slider moves from two to eight Earth radii. The point moves along the curve as the orbital period rises from 4 to 31.8 hours.](assets/orbit.gif)

This recording shows a sample widget running in Focus Chat. In the app you can drag the slider yourself. The exact chart depends on your agent.

<details>
<summary><strong>How agents return interactive widgets</strong></summary>

Focus Chat sends [widget instructions](server.mjs#L103-L108) to the CLI on stdin with each Chat and Ask prompt. Plain text is fine. For an interactive answer, return a fenced `widget` block containing self-contained HTML, inline CSS, SVG and vanilla JavaScript. Keep the explanation outside the block.

The [renderer](render.js#L4-L14) runs each widget in a sandboxed iframe. Draw the initial state, then update the chart and its labels on input. Use the reader’s language and avoid external assets, libraries and network calls.

</details>

## Version history

Click the version number above an edited answer. Compare the wording, revisit the discussion behind the edit, or **Restore as new version** to bring an earlier answer back without losing later work.

![The outline links to headings and a discussion. Version history shows the original and revised wording with a restore button.](assets/history.png)

- **Find your place.** Jump to a heading, bookmark or paused discussion from the Outline.
- **Bring a chat along.** Import ChatGPT HTML. Focus Chat asks your agent to convert supported widgets and renders math locally with [KaTeX](vendor/katex/LICENSE).
- **Take your notes with you.** Markdown exports include the revised conversation, side discussions and edit history. Widgets travel as code.

## Quick start

Install Node.js and sign in to either the Codex or Claude Code CLI. No build step or npm install required.

```sh
git clone https://github.com/cepintos/focus-chat.git
cd focus-chat
node server.mjs
```

Open **[127.0.0.1:4317](http://127.0.0.1:4317)**, select your agent below the message box and ask your first question.

<details>
<summary><strong>Use a custom agent or change the server settings</strong></summary>

Set these environment variables before starting the server.

| Variable | Purpose |
| --- | --- |
| `AGENT_CMD` | Add a **Custom** agent. Use a trusted shell command that reads the prompt from stdin and writes its answer to stdout. |
| `CODEX_BIN` | Point to a specific Codex executable. |
| `PORT` | Change the listening port from `4317`. |
| `AGENT_TIMEOUT_MS` | Change the default ten-minute timeout. |

</details>

## Your data

Focus Chat listens on loopback and saves chats as plain text in `data/conversations.json`. Git ignores that directory. Back it up before moving the app.

Your agent receives conversation context and may send it to its provider. HTML imports can also send embedded widgets to the agent for conversion.

## License

Focus Chat is released under the [MIT License](LICENSE). Bundled KaTeX files retain their [own license](vendor/katex/LICENSE).
