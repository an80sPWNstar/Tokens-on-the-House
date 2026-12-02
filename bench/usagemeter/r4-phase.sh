#!/bin/sh
# usage: r4-phase.sh <phaseN>
P=$1
cd "$(dirname "$0")"
for pair in "opus5 claude-opus-5" "opus48 claude-opus-4-8" "opus46 claude-opus-4-6"; do
  set -- $pair
  cp spec/phase$P.md ws-r4-$1/spec/
  sed "s/phase1/phase$P/g" r4-prompt.txt > ws-r4-$1/.r4prompt.txt
  ( cd ws-r4-$1 && claude -p "$(cat .r4prompt.txt)" --model $2 --effort low \
      --output-format json --permission-mode acceptEdits \
      --allowedTools "Bash(node:*)" --disallowedTools "Task" "WebSearch" "WebFetch" \
      > ../logs/r4-$1-p$P.json 2> ../logs/r4-$1-p$P.err ) &
done
wait
for m in opus5 opus48 opus46; do rm -f ws-r4-$m/.r4prompt.txt; done
