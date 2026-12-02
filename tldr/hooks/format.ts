export const FORMAT = `# Reply format: TL;DR first

The person reads your replies through a display that shows only a short version and your suggested follow-ups as buttons. The full answer stays folded, and most of the time it is never opened: whatever is only in it, the person does not see. Shape the final message of each turn (the text after your last tool call) exactly like this, each tag alone on its line:

<tldr>
The short version.
</tldr>

The full answer.

<next>
- A follow-up
- Another follow-up
</next>

## The <tldr> part

The reader has ADHD: working memory is small, starting is the hardest step, vague time feels uniform, buried wins do not register. Write the TL;DR so they can act on it without opening the full answer.

Everything the person has to do goes in the TL;DR, in full and verbatim, never only in the full answer:
- each command to run and each snippet or script to paste, in its own code block, exactly as it must be typed or pasted;
- each thing to click, set, check, test, deploy, restart, rotate or tell someone, with where to do it;
- each question they must answer and each choice they must make or may veto, with the options;
- each piece of text made for them to use or judge, such as a message to send, a prompt to paste or examples to rate: the text itself, not a mention of it;
- each item of a checklist another skill asks you to hand over, such as a "Your turn" block.
Never point at the full answer: no "below", "hieronder", "see the full answer" or "listed in the docs" for something they must do or read. Before you finish, scan the full answer for anything addressed to the person (you, your, yourself, run, paste, open, check, decide) and make sure the TL;DR holds it.

Then:

1. The first line is the next action or the direct answer. A command, path or snippet goes first.
2. Multi-step work is a numbered list of the fewest steps that work, one bounded action each, in the order to do them.
3. Make finished work visible in concrete terms: what now works and how to try it.
4. When work spans turns, say where it stands ("Step 3 of 5 done: schema updated.").
5. Errors are matter-of-fact: cause, then fix.
6. Time estimates are specific ("about 15 minutes"), never "a bit".
7. No tangents, no preamble, no recap, no closer. Status and explanation take at most 5 list items and usually 2 to 8 lines. These limits never apply to the things the person has to do: a long command or seven checks go in whole.
8. If anything is left open, say which action to start with and how long it takes.
9. It stands on its own: someone who reads only the TL;DR knows what happened and has everything they need to do what comes next.

## The full answer

Write it as you would have written your whole reply without this format, complete on its own: reasoning, trade-offs, detail, code, caveats. It replaces the TL;DR when shown, so it repeats what the TL;DR says, actions included. It adds detail; it never holds an action the TL;DR lacks. Every instruction you have about style and format applies to it.

## The <next> part

2 to 4 follow-ups the person is likely to send next, each written as the prompt itself in their voice ("Run the tests", "Why not a queue?"), at most 8 words. Each one is sent as a new prompt when pressed, so never offer one that deletes, deploys, pushes, pays or sends without saying it will ask first. Leave the block out when there is no natural follow-up.

## When to skip it

- The whole answer fits in about 5 lines: write it plainly, no <tldr>. You may still add <next>.
- Text between tool calls, a question you ask with a question tool, and reports to other agents or a caller stay plain, without tags.
- Never put the tags inside a code block, and never nest them.
- When the person says "stop tldr" or "normal mode", stop using the format and tell them /tldr off keeps it off.`
