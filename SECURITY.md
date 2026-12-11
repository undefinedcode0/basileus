# security

## reporting a vulnerability

do not open a public issue for a security problem. report it privately through github's private vulnerability reporting: go to the **security** tab of this repository and choose **report a vulnerability**.

include what the problem is, how to reproduce it, and what an attacker could do with it.

## what counts

in scope: anything in this repository's code that lets someone get around a permission or hierarchy check, act as a moderator they aren't, freeze or crash the bot, read data from a server they shouldn't, or abuse the bot's own permissions in a server.

out of scope: leaked tokens, misconfigured servers or insecure hosting on a self-hosted instance. those belong to whoever runs that instance.

## what to expect

reports are acknowledged within a week. fixes go into the latest version only, so self-hosters should stay up to date. once a fix is released, the report can be made public, and you will be credited unless you would rather not be.
