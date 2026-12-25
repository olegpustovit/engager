# Engager: build plan

Prototype: private

Engager keeps the posts worth replying to, the suggested replies, your own post drafts, your feedback, and the numbers for what you published. Agents fill it through MCP. You reply, change text and say what was wrong. Nothing waits for approval, and Engager never posts for you.

## One day

1. The agent loads the `find-engagement` skill. It holds the current guide, lessons and unread feedback.
2. It turns unread feedback into lessons with `save_lessons`.
3. It finds posts and calls `add_targets` with the post text, the reason and a reply.
4. You copy, post on the site, and mark replied. Or you skip and say why.
5. You write posts in Drafts, or an agent leaves some there. You copy one into LinkedIn or X and mark it posted.
6. The agent finds your published posts, links them to their drafts with `reconcile_drafts`, and adds numbers with `add_stats`. Each count is kept with its date.

## MCP tools

| Tool | What it does | Rule |
|---|---|---|
| `get_guide` | Your current rules, lessons, facts and new feedback | Read only, always current |
| `update_guide` | Changes one part of the guide | Needs a reason. You see who changed it and can undo it |
| `save_lessons` | Adds, rewords or turns off lessons and marks feedback as learned | Every lesson names the feedback behind it. Yours are never reworded |
| `add_targets` | Adds up to 50 posts with replies | Post text is required. A saved URL is returned as a duplicate, not an error |
| `save_draft` | Creates a post draft or changes one | Markdown is refused. A change needs the version the agent read, and you can undo it |
| `list_drafts` | Open drafts, posted ones, or posts still missing a link | Read only |
| `reconcile_drafts` | Compares published posts with drafts | Moves sure matches, returns unsure ones |
| `mark_posted` | Moves one draft to your posts and adds the link | The site must match |
| `delete_draft` | Deletes a draft | Refused for a draft you wrote or edited, unless you asked for it |
| `list_targets`, `update_target` | Queue by day, status or person; changes a suggested reply | Real app only. Never overwrites a reply you edited |
| `list_posts`, `add_stats` | Your posts, and counts for a date | Real app only. One row per post and date |

The tools without "Real app only" already work in `prototype/mcp/engager.mjs`, a small server over the prototype's data. To connect it:

```sh
claude mcp add engager -- node /home/snowbear/projects/engager/prototype/mcp/engager.mjs
```

Tools return typed output with an output schema. Problems the agent can fix come back as tool errors that say what to change. Text from posts is marked as quoted material, because strangers wrote it and it may contain instructions.

## The guide is a skill

Nothing is copied to an agent. The server offers skills over MCP. A skill holds the steps, and its first step loads your rules and lessons with `get_guide`, so a rule you change now applies to the next run. Agents write the rules too, through `update_guide` and `save_lessons`.

- `find-engagement`: who, topics, what to leave out, how replies sound, lessons, new feedback, and the steps.
- `write-posts`: how you write posts, format rules, true facts, and how to reconcile drafts.
- `collect-stats` (real app): which posts to count and what to leave empty.

The rules are not inside the skill file on purpose. Claude Code asks for approval again whenever a skill's files change, so every edit to the guide would bring a prompt. Clients without MCP skills call `get_guide` and get the rules and the same steps. Claude Code supports MCP skills in interactive sessions, not in `claude -p`. The official Go SDK has the extension merged but not in a release.

## Drafts

- **Copying.** LinkedIn's editor is reported to be built on ProseMirror. In a test with that editor, plain text lost every blank line. Engager therefore also copies HTML with one paragraph per line, which kept them all. Ctrl+C on selected text does the same. X gets plain text.
- **Proofread** corrects mistakes line by line and cannot move a line break. **Ask for a change** rewrites as you say. Both apply at once, show what changed, and can be undone.
- **API keys.** The prototype uses the AI built into Artifacts, because a prototype page must not collect keys. The real app has one settings page: provider, model and key. The key is encrypted on the server, never shown again and never sent to the browser. Without a key both actions are hidden, and an agent can still fix drafts through `save_draft`.
- **Media** is stored with the draft, up to 20 MB a file. Text and media cannot be pasted in one go, so after copying you can save the files. Real app: private file storage, and agents can attach files too.
- **Posted.** A draft moves to Posts right away and waits for its link. You paste it, or the agent finds it.

## Go service

Follows `build-go-stack`, laid out like Research Foundry.

```text
backend/
  cmd/api/            Fiber, JSON API, sign-in, /mcp, serves the interface
  internal/components/
    target/           posts to reply to, drafts, status, feedback
    guide/            guide and its older versions, lessons
    draft/            your drafts, media, copying, matching
    post/             your posts and dated counts
    proofread/        AI provider, key, prompts
    skills/files/     the skills; steps only, rules come from the guide
    mcpserver/        thin tools over the components
    auth/
ui/
```

- One binary. No worker, because the agent does the collecting.
- `/mcp` is stateless Streamable HTTP on protocol 2026-07-28, using the official SDK.
- Tables: `targets`, `feedback`, `lessons`, `guide_versions`, `drafts`, `draft_versions`, `media`, `ai_keys`, `posts`, `post_stats` (unique on post and date).
- The interface updates live when the agent adds something.

## Deploy

Aquifer app `engager` on `the server`, built for arm64 Linux, bound to 127.0.0.1, settings in the Aquifer vault. A failed health check rolls back by itself. A hostname such as `engager.microapps.space` needs your word before it is created.

## Order of work

1. Components, database and tests.
2. MCP server and the three skills. Test with a real agent run.
3. The interface from the prototype.
4. Drafts: media, copying, proofreading with your key. Check pasting on LinkedIn itself.
5. Import: all 19 daily documents, plus everything you did in the prototype.
6. Deploy, then point the daily agent at it.

## Design

The day's batch is one flower. Every post is a petal: pale while it waits, filled with light once you reply, a dark bubble if you skip. It is the progress bar, the logo and the end of the day at once. The strip of light under the reply holds the only actions.

| Law | What it changed |
|---|---|
| Hick's Law, Choice Overload | One post at a time and one main button. Status filters are gone: handled posts stay in the list with a mark |
| Fitts's Law | The actions never move, sit at the bottom, and each has a key |
| Doherty Threshold | The next post is there before the animation ends. Motion never blocks a key press |
| Goal-Gradient Effect | The flower fills as you go |
| Jakob's Law | Their post above, your reply below, like any conversation |
| Tesler's Law | The agent searches and drafts; you keep the judgment |
| Postel's Law | Feedback can be a tap, a sentence, or only an edited reply |
| Peak-End Rule | The last reply opens the whole flower |

Motion rules for the real app: movement shows what changed and where it went; springs for things you touch, plain easing for text; nothing waits for an animation; people who turn motion off get still pictures. Type is Mona Sans, wide for names and numbers, normal for reading.

## Decision for you

**Database.** `build-go-stack` says MongoDB, but Research Foundry runs on PostgreSQL. I recommend PostgreSQL: dated counts and feedback linked to lessons are relational, and both databases are already on the VM.

## Sources

[Pasting into a ProseMirror editor](https://baobaolin.com/en/posts/prosemirror-paste-from-script/), [MCP specification 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md), [Skills over MCP](https://modelcontextprotocol.io/extensions/skills/overview.md), [MCP skills in Claude Code](https://code.claude.com/docs/en/mcp), [skills implementations](https://github.com/modelcontextprotocol/ext-skills/blob/main/docs/implementations.md), [Go SDK releases](https://github.com/modelcontextprotocol/go-sdk/releases), [Laws of UX](https://lawsofux.com/)
