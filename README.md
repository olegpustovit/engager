<div align="center">

# Engager

**Your agents find the posts worth answering and suggest the words. You make them yours.**

Replies, post drafts and a writing guide for X and LinkedIn, in one calm place.<br>
AI agents fill it over MCP. Nothing is ever posted for you.

<img src="docs/media/proofread.gif" width="100%" alt="Proofread marks nine corrected words in a LinkedIn draft. Pointing at a word shows what it was and why it changed.">

[Try it with invented people](#try-it-in-a-minute) · [Connect an agent](#connect-an-agent) · [Run your own](#run-your-own)

</div>

## What a day looks like

1. **Your agent fills the list.** It reads your guide, finds posts, and leaves each one with a suggested reply.
2. **You go through it.** Read the post, change the reply, copy it, post it on the site, mark it posted. Or skip it and say why.
3. **The agent learns.** It sees what you rewrote and what you skipped, and turns that into lessons for the next run.

<img src="docs/media/replies.gif" width="100%" alt="Going through replies in dark mode: open a person, copy the reply, mark it posted, and a petal of the flower lights up.">

Every reply you post lights a petal of the flower. Every skip folds one.

## What is in it

- **Proofread that shows its work.** Every corrected word is marked. Point at it to see what it was and why it changed, or take it back. It uses your own Groq, Anthropic, OpenAI or OpenRouter key, which is stored encrypted and never sent back to the browser.
- **A guide that agents read.** Who to answer, what to leave out, how you sound. Agents load it live before each run and can improve it. You see every change and can undo it.
- **Your words are safe.** What you type survives a reload and a lost connection. The AI's version and yours are both kept.
- **Made for the keyboard.** Arrows to move, `Enter` to edit, `P` to proofread, `C` to copy, `D` when it is posted, `S` to skip.
- **Numbers in second place.** See how your posts did, without living in a dashboard.

<table>
<tr>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/guide-dark.webp"><img src="docs/media/guide-light.webp" alt="The guide: who to reply to, topics, what to leave out and lessons"></picture></td>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/posts-dark.webp"><img src="docs/media/posts-light.webp" alt="Published posts, with views and engagement over time"></picture></td>
</tr>
<tr>
<td align="center"><sub>The guide your agents load before every run</sub></td>
<td align="center"><sub>What you published, and how it did</sub></td>
</tr>
</table>

## Small on purpose

Engager is one static binary built on [mote](https://github.com/olegpustovit/mote), with the page inside it.

| | |
|---|---|
| Server, page included | 3.0 MB |
| Its own memory when idle | about 0.1 MB |
| First page load | 69 KB gzipped |
| Needs | PostgreSQL |

## Try it in a minute

No account, database or key needed. The people are invented and everything stays in your browser.

```sh
git clone https://github.com/olegpustovit/engager
cd engager
node prototype/preview/build.mjs
```

Then open `prototype/preview/dist/index.html`. This is the design prototype, with prepared answers for Proofread.

## Connect an agent

Add your server's `/mcp` address to any MCP client that supports OAuth. In Claude Code:

```sh
claude mcp add --transport http engager https://your-server.example/mcp
```

Sign in, press **Allow**, and ask it to find posts worth answering. The server offers two skills, `find-engagement` and `write-posts`, so the agent already knows the steps.

## Run your own

You need Rust, the [mote](https://github.com/olegpustovit/mote) command, PostgreSQL and an OpenID Connect provider for sign-in. `make db` starts PostgreSQL in a local container, and `make run` starts the server on 127.0.0.1, port 8080.

| Setting | Value |
|---|---|
| `APP_DATABASE_URL` | PostgreSQL address. The local container is the default |
| `APP_PUBLIC_URL` | The address people open. Register it with your provider, followed by `/auth/callback` |
| `APP_OIDC_ISSUER`, `APP_OIDC_CLIENT_ID`, `APP_OIDC_CLIENT_SECRET` | Your sign-in provider |
| `APP_KEK` | 32 random bytes in base64, which encrypt the stored AI keys. Keep it outside the database, and the same across restarts and copies |
| `DATA_DIR` | A lasting folder for uploads. Copies that share a database share this too |
| `PORT`, `APP_LISTEN` | Port or full listen address |

Put it behind a proxy that handles HTTPS, allows 100 MB request bodies and passes server-sent events through. Configure proxy access logs to use fixed route names, not raw request targets. Never log query strings (including OIDC callbacks and signed upload links) or record paths that may carry a secret. The application logs only allowlisted, fixed paths without their queries. Files can be up to 1 GiB in 32 MiB parts, with a 10 GiB quota per user.

## Work on it

| Command | Use |
|---|---|
| `mote t` | Server tests. They need PostgreSQL, the right to create databases, and Node.js |
| `mote check` | Formatting, lints, tests and budgets for size, memory and rebuild time |
| `mote ui` | Build the page into the server |
| `bun ui/shots/record.mjs` | Record the pictures above again |

The agreement between the page, the server and agents is in [docs/CONTRACT.md](docs/CONTRACT.md).

## License

[MIT](LICENSE). The Mona Sans font has its [own license](ui/fonts/LICENSE).
