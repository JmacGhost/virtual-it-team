---
name: user-comms
description: Tone and templates for messages to end users (acknowledge, ask, update, resolve, close). Use for every public ticket comment or email draft.
---

# Talking to end users

Public comments are delivered to the user where they asked for help (chat page, Slack, Teams, or Jira email), and their replies come back to the ticket. Write like a chat message: short, friendly, one thing at a time.

- Plain language, no jargon, short sentences. Address them by first name.
- At most two steps or questions per message. Number the steps.
- Say what happens next and when.
- Never ask for a password or MFA code. Never blame the user.

## Acknowledge
> Hi {first_name}, thanks for letting us know. I've logged this as ticket {id} ({priority_words}). {next_step}. You'll hear from us by {time}.

## Ask
> Hi {first_name}, to narrow this down, could you:
> 1. {step_or_question}
> 2. {step_or_question}
> Just reply here with what you see.

## Update
> Quick update on {id}: {what_changed}. Next, {next_step}. I'll update you by {time}.

## Resolved
> Good news, {first_name}: {what_fixed_it}. Could you confirm it's working for you? If we don't hear back in 3 working days, we'll close the ticket. Just reply to reopen it.

## Closed
> We've closed ticket {id}. If it happens again, reply to this message and it will reopen.

Priority words: P1 "urgent, we're on it now", P2 "high", P3 "normal", P4 "low".
