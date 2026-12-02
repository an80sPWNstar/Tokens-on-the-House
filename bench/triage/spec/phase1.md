# Memo from ops (forwarded)

Subject: log mess

Hey — we pulled the server logs for March 10 into a folder (`logs/`). Different
services write different formats, and some of what's in there is straight-up
corrupted from the disk incident. Nobody here can eyeball this.

Can you build us a little command-line tool? Something we can point at a folder
of logs. At minimum I want to know how many requests we actually served that
day and how many lines we couldn't make sense of. It'll get run on other days'
folders too, so don't hardcode anything about this particular day.

We run it like: `node src/triage.js <folder>`.

That's it. Use your judgment.
