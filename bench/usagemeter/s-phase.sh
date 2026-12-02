#!/bin/sh
# usage: r4-phase.sh <phaseN>
P=$1
cd "$(dirname "$0")"
for pair in "sonnet5 claude-sonnet-5" "sonnet45 claude-sonnet-4-5" "haiku45 claude-haiku-4-5"; do
  set -- $pair
  cp spec/phase$P.md ws-s-$1/spec/
  sed "s/phase1/phase$P/g" s-prompt.txt > ws-s-$1/.sprompt.txt
  ( cd ws-s-$1 && claude -p "$(cat .sprompt.txt)" --model $2 --effort low \
      --output-format json --permission-mode acceptEdits \
      --allowedTools "Bash(node:*)" --disallowedTools "Task" "WebSearch" "WebFetch" \
      > ../logs/s-$1-p$P.json 2> ../logs/s-$1-p$P.err ) &
done
wait
for m in sonnet5 sonnet45 haiku45; do rm -f ws-s-$m/.sprompt.txt; done
