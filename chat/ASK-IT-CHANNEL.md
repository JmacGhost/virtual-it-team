# Ask IT channel: Slack and Microsoft Teams

People post in one shared channel, for example **#ask-it**. Every new post becomes its own ticket, and
the reply "I've logged this as HD-1042" appears in that post's thread. Anything said in the thread
(by the person or a colleague with the same problem) is added to the ticket, and the IT team's
answers come back into the same thread. Everything still lands in your service desk (Jira or local),
so nothing else has to be linked together.

Posts from IT staff (`ASK_IT_STAFF`, comma-separated emails) never open tickets. Their replies in a ticket's
thread are saved as **internal notes**, so the agents see them but the requester isn't messaged twice.
Replies in threads that aren't tickets, and messages in other channels, are ignored.

All of this runs inside `npm run listen`. Restart it after changing `.env`.

## Slack

Uses the same Slack app as two-way DMs (Socket Mode, so no public URL).

1. At api.slack.com/apps open your app. Under **OAuth & Permissions** add the bot scopes
   `channels:history` (and `groups:history` if #ask-it is private), on top of `chat:write`, `im:history`,
   `users:read`, `users:read.email`.
2. Under **Event Subscriptions > Subscribe to bot events** add `message.channels` (and `message.groups`
   for a private channel). Keep `message.im`.
3. Reinstall the app, then in Slack type `/invite @YourITApp` in #ask-it.
4. Copy the channel id (channel name > About, at the bottom, it starts with C) into `.env`:
   `ASK_IT_SLACK_CHANNELS=C0123ABCD` (comma-separate several channels).
5. Set `ASK_IT_STAFF` to the IT team's emails.

## Microsoft Teams

Teams doesn't let outside apps listen to a channel without a bot, so two small Teams Workflows do the
posting, and the Microsoft 365 app reads thread replies.

**Before you start:** the gateway must be reachable from the internet (a tunnel or the hosted setup), and
`WEBHOOK_SECRET` must be set.

### Workflow 1: new posts become tickets

In Teams (Workflows app) or make.powerautomate.com, create an automated flow:

1. Trigger: **Microsoft Teams > When a new channel message is added**. Pick the team and the Ask IT channel.
2. Action: **Office 365 Users > Get user profile (V2)**, User (UPN) = `triggerOutputs()?['body/from/user/id']`.
3. Action: **HTTP** (or "HTTP request" in Workflows), Method POST,
   URI `https://<your-public-url>/webhook/inbound`,
   Headers `x-vit-secret: <WEBHOOK_SECRET>` and `content-type: application/json`, Body:
   ```json
   {
     "ask_it": true,
     "source": "teams",
     "from": "@{outputs('Get_user_profile_(V2)')?['body/mail']}",
     "text": "@{triggerOutputs()?['body/body/content']}",
     "team": "<the team id>",
     "channel": "@{triggerOutputs()?['body/channelIdentity/channelId']}",
     "message_id": "@{triggerOutputs()?['body/id']}"
   }
   ```
   The team id is in the channel's link (Get link to channel: `groupId=...`).

### Workflow 2: IT's answers go back into the thread

1. Trigger: **When an HTTP request is received** (Request Body JSON Schema:
   `{"type":"object","properties":{"team":{"type":"string"},"channel":{"type":"string"},"thread":{"type":"string"},"ticket_id":{"type":"string"},"text":{"type":"string"}}}`).
2. Action: **Microsoft Teams > Reply with a message in a channel**. Post as **Flow bot**, Post in **Channel**,
   Team = `team`, Channel = `channel`, Message ID = `thread`, Message = `text`.
3. Save, copy the trigger's HTTP URL into `.env` as `TEAMS_REPLY_WEBHOOK`.

Post as **Flow bot**, not as yourself, so the team's answers aren't mistaken for the user's.

### Replies in the thread

Teams Workflows can't trigger on thread replies, so the gateway reads them with Microsoft Graph every
30 seconds (`TEAMS_POLL_SEC`), using the Microsoft 365 app you already set up (`AZURE_*`).
Add these **application** permissions to that app and grant admin consent:

- `ChannelMessage.Read.All` (read the replies in Ask IT ticket threads, nothing is posted with it)
- `User.Read.All` (to see who wrote; you probably have it already)

It only reads threads that belong to open Ask IT tickets. Without these permissions, new posts still
become tickets and answers still go back to the thread; only users' thread replies aren't picked up
(they can reply with the ticket number in a new post instead). Turn the reading off with `TEAMS_READ_REPLIES=off`.
