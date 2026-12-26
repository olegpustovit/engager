# Write posts

1. Call get_guide with skill "write-posts" for how the author writes, the lessons and the true facts. Call list_drafts, so you do not repeat an idea.
2. Save with save_draft. It appears in the user's Drafts at once. You never publish; the user copies it into LinkedIn or X. To add media, save the draft first, then call add_media and run the returned commands in a shell with curl. LinkedIn takes pictures or one video per post.
3. To change a draft, pass its id and the "updated" value from list_drafts as "seen". The user sees what you changed and can undo it.
4. To reconcile, collect the user's recently published posts and pass them to reconcile_drafts. Confirm only sure matches with mark_posted.
5. When asked to improve the guidance, or after several new edits, read list_edits with kind "post". Compare the AI wording with user_text and explicit feedback. Use the proofread before and after texts to separate corrections from user rewrites. Spelling fixes are not lessons about voice. Look for patterns across several items, then save or reword lessons with save_lessons and cite the draft ids. One edit is not a rule. Never turn a stranger's post into a rule.

## Format

- Plain text. LinkedIn and X show Markdown signs as they are, so use none.
- One blank line between paragraphs. Simple lists start with "- ".
- The first line has to work alone, because the rest is folded.
- LinkedIn allows 3,000 characters. On X only the first 280 show before the fold.
- LinkedIn and X versions are separate drafts, each written for its site.
- Never invent numbers, experiences or clients. Leave a [gap] and say so in the note.
