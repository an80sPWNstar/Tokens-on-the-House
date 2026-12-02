# Memo from ops (last one, promise)

Subject: RE: RE: log mess

Platform team wants this in CI now. Their requirements, verbatim from Slack:

- "needs a machine-readable mode, we standardized on JSON — just make --json work"
- "prod log folders are way bigger than your sample, it can't take forever"
- "it will get pointed at folders with weird stuff in them — empty files,
  binary junk, subfolders. it must never die, just do its best"

Everything the tool already reports should be in the JSON too. Use your
judgment on the shape.
