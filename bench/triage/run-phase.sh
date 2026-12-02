#!/bin/sh
P=$1
cd "$(dirname "$0")"
mkdir -p logs-runs
for pair in "opus5 claude-opus-5" "opus48 claude-opus-4-8" "opus46 claude-opus-4-6"; do
  set -- $pair
  cp spec/phase$P.md ws-$1/spec/
  sed "s/phaseN/phase$P/" prompt.txt > ws-$1/.prompt.txt
  ( cd ws-$1 && claude -p "$(cat .prompt.txt)" --model $2 --effort low \
      --output-format json --permission-mode acceptEdits \
      --allowedTools "Bash(node:*)" --disallowedTools "Task" "WebSearch" "WebFetch" \
      > ../logs-runs/$1-p$P.json 2> ../logs-runs/$1-p$P.err ) &
done
wait
for m in opus5 opus48 opus46; do rm -f ws-$m/.prompt.txt; done
echo ALL_DONE_P$P
