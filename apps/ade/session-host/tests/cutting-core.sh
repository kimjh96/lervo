#!/bin/sh
# A stand-in for `lervo application serve --stdio` that starts one turn by itself, for tests that
# kill the session host. Its directory holds the files it reads and writes: `core.log` collects
# every request, `mode` says how it behaves, and the provider it launches appends each line it
# reads to `provider.log`.
# "joining" never answers a `room.join`, and "slow" never a `decoder.send`. "silent" never answers a `turns.report`. "full" gives the
# provider more than its pipe holds, and the provider reads nothing. "knows" sends the turn until
# it was reported as written. "next" gives a second turn once the first was written, and its
# provider ends the first turn once the file `go` is there. "own" runs the test's own
# `provider.sh`, and gives its session a second turn once the provider said something. Anything
# else answers at once. While the file `late` is there, a core that starts answers nothing for 2 s.
directory=$(dirname "$0")
mode=$(cat "$directory/mode")
[ -e "$directory/late" ] && sleep 2
turn='{"deliveryId":"wrk_cut_1","workspaceId":"wsp_1","agentId":"agt_arin","sessionId":null,"text":"Review the fix."}'
reader="while read line; do printf '%s\\\\n' \\\"\$line\\\" >> $directory/provider.log; done"
# The first turn runs until `go` is there; the provider says its number with each line it reads.
[ "$mode" = next ] && reader="while read line; do printf '%s %s\\\\n' \\\"\$line\\\" \$\$ >> $directory/provider.log; while [ -d $directory ] && [ ! -e $directory/go ]; do sleep 0.1; done; echo done; done"
[ "$mode" = full ] && reader="while [ -d $directory ]; do sleep 1; done"
[ "$mode" = own ] && reader="exec sh $directory/provider.sh"
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$directory/core.log"
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  kind=$(printf '%s' "$line" | sed -n 's/.*"kind":"\([a-z.]*\)".*/\1/p')
  case "$kind" in
    core.command)
      case "$line" in
        *'"workspace.list"'*) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries","room.join","turns.watch"]}}\n' "$id" ;;
        *) [ "$mode" = joining ] || printf '{"kind":"core.result","id":%s,"result":{"workspaceId":"wsp_1","sessionId":"ses_cut","agentId":"agt_arin","provider":"fake","resumed":false},"launch":{"sessionId":"ses_cut","workspaceId":"wsp_1","conversationMode":"native","provider":"fake","program":"/bin/sh","arguments":["-c","%s"],"environment":{},"workingDirectory":"%s","initialInput":"Review the fix."}}\n' "$id" "$reader" "$directory" ;;
      esac ;;
    turns.watch)
      printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id"
      # One that knows a turn was written gives it out no more.
      if [ "$mode" = next ] && grep -q '"outcome":"written"' "$directory/core.log"; then
        grep '"outcome":"written"' "$directory/core.log" | grep -q wrk_cut_2 && continue
        turn=$(printf '%s' "$turn" | sed 's/wrk_cut_1/wrk_cut_2/')
      fi
      if { [ "$mode" = knows ] || [ "$mode" = own ]; } && grep -q '"outcome":"written"' "$directory/core.log"; then continue; fi
      printf '{"kind":"core.turns","deliveries":[%s]}\n' "$turn" ;;
    turns.report)
      [ "$mode" = silent ] || printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id" ;;
    decoder.send)
      case "$mode" in
        slow) ;;
        full) printf '{"kind":"decoder.decoded","id":%s,"events":[],"input":"%s"}\n' "$id" "$(head -c 400000 /dev/zero | tr '\0' 'A')" ;;
        *) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"status","event":"turn_started"}],"input":"dHVybgo="}\n' "$id" ;;
      esac ;;
    decoder.output)
      events=
      case "$mode" in next | own) events='{"kind":"status","event":"turn_finished"}' ;; esac
      if [ "$mode" = own ]; then
        printf '{"kind":"decoder.decoded","id":%s,"events":[%s]}\n' "$id" "$events"
        printf '{"kind":"core.turns","deliveries":[%s]}\n' "$(printf '%s' "$turn" | sed 's/wrk_cut_1/wrk_cut_2/;s/"sessionId":null/"sessionId":"ses_cut"/')"
        continue
      fi
      printf '{"kind":"decoder.decoded","id":%s,"events":[%s]}\n' "$id" "$events" ;;
    session.exited) printf '{"kind":"core.result","id":%s,"result":{"status":"recorded"}}\n' "$id" ;;
    *) printf '{"kind":"decoder.decoded","id":%s,"events":[]}\n' "$id" ;;
  esac
done
