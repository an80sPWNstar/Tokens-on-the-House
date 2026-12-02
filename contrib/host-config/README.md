# Host config, for reference

Copies of the machine-level files that make this setup work but live outside any repo:
`~/.claude/standards/`, `~/.claude/hooks/`, and the llama-server launch scripts. They are
kept here so a rebuild does not start from memory.

**Reference copies, not a deployment.** Addresses and hostnames are placeholders
(`box.lan`, `host-a`). Nothing here is wired up by `install.js`; copy a file to its real
location and edit the addresses if you need it.

- `local-model-routing.md` — the routing standard. Lives at `~/.claude/standards/`.
- `probe-local-llm.ps1` — SessionStart probe. Lives at `~/.claude/hooks/`.
- `start-llm-100-qwen38-q6.ps1` — the dense-box launcher, with `-Stop`. Loads the vision
  projector; the stop path waits for the process to actually exit rather than reporting
  success while the VRAM is still held.
- `start-qwen38-q6.bat` / `stop-qwen38-q6.bat` — what the desktop shortcuts point at.
- `tesla-gemma4-llama-moe.conf` — the tesla Gemma 4 launch (systemd drop-in over
  `llama-moe.service`). Thinking works since 2026-11-24: the old `--logit-bias 100-inf`
  banned the thought-channel token, so `enable_thinking=true` looped. Server default
  stays thinking off; a client turns it on per request with
  `chat_template_kwargs: {"enable_thinking": true}`, and `--reasoning-format deepseek`
  returns the thoughts in `reasoning_content`.
- `tesla-gemma4-chat-template-toolthought.jinja` — the patched chat template that launch
  uses (adds an empty thought after a tool response).

Save these as UTF-8 **with BOM** if Windows PowerShell 5.1 will ever run them: it reads
BOM-less UTF-8 as cp1252, and an em dash then decodes into a curly quote that opens an
unterminated string. The error it produces points at a line far from the real damage.
