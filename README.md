# Focus Chat

Ask a question in the margin of an AI answer. Keep reading, come back later, and fold the useful part of the discussion into the original text.

Say an answer claims that “doubling the sample size halves the error.” Select that sentence and click **Ask about this**. Ask whether the error actually falls by a factor of √2. Once you understand the distinction, click **Propose edit** and review the change before applying it.

- **Rewrite** replaces the passage.
- **Expand** adds an explanation below it.
- **Footnote** keeps the detail out of the way.

Pause a discussion to pick it up later, bookmark a passage in the outline, or export the revised chat as Markdown. You can also import a ChatGPT conversation from HTML.

## Run locally

With Node.js and a signed-in Codex or Claude CLI installed, run this from the project directory.

```sh
node server.mjs
```

Open [127.0.0.1:4317](http://127.0.0.1:4317) and select your CLI in the message box. No build or npm install required. [KaTeX](vendor/katex/LICENSE) is bundled for math rendering.

To use another agent, start the server with `AGENT_CMD` set to a trusted shell command that reads a prompt from stdin and writes the answer to stdout. Select **Custom** in the app.

## Where your text goes

The server listens on loopback and saves chats in `data/conversations.json` as plain text. Git ignores that directory. Back it up before moving the app.

Your selected CLI receives the conversation or passage context and may send it to its provider. Importing HTML can also send embedded widgets to the agent for conversion.
