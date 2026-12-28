#!/bin/sh
# A stand-in for `lervo application serve --stdio`: it answers each core-link request by its id
# with a fixed response, and exits with status 1 when a command's instruction is "crash", after
# writing "resident crashed" to standard error. Its first argument
# picks a release: "older" advertises no commands and ends on `provider.list`, as a release from
# before the provider list does, "later" names `provider.list` in `laterCommands`, "invalid" answers `provider.list` with a malformed result, and
# "rooms" also advertises `decoder.deliveries` and answers output "mention\n" (`bWVudGlvbgo=`)
# with a finished turn that delivers a mention. "questions" also advertises `decoder.questions`,
# records each `workspace.start`, answers output "ask\n" (`YXNrCg==`) with a question with
# choices and the reply "allow\n", and answers `decoder.answer` with "Blue\n" and the turn that
# goes on.
# "watching" also advertises `changes.watch`, answers it, and then reports one project's agents
# as changed; "unwatching" advertises it and refuses it.
# "calling" advertises `decoder.deliveries` and `turns.watch`, answers the watch, and then
# sends one delivery; "uncalling" advertises it and refuses it. "unsaving" is "calling" that cannot
# save a `session.stopped`, and "mutestops" one that never answers it. "numbering" is "calling" that
# also advertises `decoder.message_id`, `decoder.pressed_at`, `core.notices`, `core.work_next`
# (which the adapter never asks for), and `message.read`, and keeps one message; "numbers" advertises `decoder.message_id` alone. "ending" is "calling" that
# also advertises `decoder.questions`, `turns.ended`, and `turns.unread`, answers the end, and adds
# "<pid> turns.ended <sessionId>" to the trace, or "<pid> turns.unread <sessionId>" for one with `unread`.
# "draining" is "ending" that also advertises `turns.unwatch`, answers it, and adds
# "<pid> turns.unwatch -" to the trace. It does not know `turns.unread` and ends on it.
# "fragile" is "watching" and "brittle" is "current", except that the first process of either
# exits as it starts, as a resident core that is not ready yet does.
# "joins" also advertises `room.join`, and "running" `room.join` and `room.running`; both record
# each `room.join` and answer it with a joined session. "continuing" also advertises `room.join`
# and `session.continues`, and "claiming" those and `session.claimed`; they and "joins" record each
# `core.open` too. "renewing" also advertises `room.join` and `session.renews`, and says of every
# `decoder.open` with `renews` that its session runs on outdated settings.
# "naming" also advertises `session.decoder`, and "closing" `session.decoder` and `room.interrupted`.
# "origins" also advertises `decoder.peer_origin`, and answers a `transcript.read` that asks for
# `peerOrigin` with one peer message that names the conversation it came from. "senders" also
# advertises `decoder.peer_sender`, and adds the sending agent to that message for a read that asks
# for `peerSender`. "resumes" also advertises `decoder.peer_origin` and `transcript.resume`, answers a
# read that asks for `resume` with a mark, a read after mark "m1" with what follows it, and a read
# after mark "gone" as a lost mark.
# "holds" also advertises `decoder.peer_origin` and `decoder.held_answers`, and answers a `transcript.read` that asks for
# `heldAnswers` with an answer and its mark.
# "signals" also advertises `session.background` and `session.activity`, and answers output
# "work\n" (`d29yawo=`) with a retry's activity and one background command.
# "moving" also advertises `decoder.stop_input` and `decoder.in_turn`, and adds
# "<pid> in_turn <decoderId>" to the trace for a `decoder.open` that says a turn runs.
# "outgrown" also advertises `session.command_outgrew`, and records and answers it.
# Every release records each `decoder.close`.
# Its second argument, when given, is a file that collects every `session.exited`, `changes.watch`,
# `decoder.open`, `decoder.send`, and `decoder.interrupt` it receives (an "older" release ends on a
# `decoder.open` that names a session and on any `decoder.interrupt`),
# and its third, a file that gets one line, the process's ID, each time the process starts. Output "finish\n"
# (`ZmluaXNoCg==`) finishes the turn, output "stream\n" (`c3RyZWFtCg==`) starts a message whose
# text streams, and a `decoder.send` of "slow" waits for the test: it makes the file of
# starts with `.asked` added, and answers once the one with `.answer` added is there. Its fourth, when given, is a trace file: each decoder
# request adds "<pid> <kind> <decoderId>", a request for a decoder this process never opened
# fails with `decoder_not_found` and adds "<pid> not_found <decoderId>", and the end of its input
# adds "<pid> exit".
# A release written "@<file>" is read from that file at each start, so a test can change the
# release between two starts. A release that starts with "late-" fails its first `workspace.list`
# with `list_failed` and then behaves as the release named after the prefix. One that starts with
# "mute-" never answers a `workspace.list`.
# A decoder routes once a `decoder.open` named it with `"deliveries":true` in this process; only
# then does output "mention\n" carry its delivery. A `decoder.send` with a `deliveryId` shows the
# turn as its sender's message, a `peer_message`, as a core that routes does.
# Its fifth argument, when given, is a file that gets one line for each `workspace.list`.
# Output "die\n" (`ZGllCg==`) ends the process with status 1 without an answer, once for each
# file of starts: the process that starts next answers it as any other output.
# Each `decoder.output` a process receives adds "<pid> <data>" to the file of starts with `.outputs` added.
release="${1:-current}"
reports="${2:-}"
starts="${3:-}"
trace="${4:-}"
lists="${5:-}"
case "$release" in @*) release=$(cat "${release#@}") ;; esac
late=""
case "$release" in late-*) late=1; release="${release#late-}" ;; esac
mute=""
case "$release" in mute-*) mute=1; release="${release#mute-}" ;; esac
opened=""
routed=""
[ -n "$starts" ] && printf '%s\n' "$$" >> "$starts"
case "$release" in fragile|brittle) [ "$(wc -l < "$starts" | tr -d ' ')" = 1 ] && exit 1 ;; esac
launch='{"sessionId":"0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c","workspaceId":"wsp_1","conversationMode":"native","provider":"claude","program":"/opt/claude","arguments":["--print"],"environment":{"LERVO_TEST":"1"},"workingDirectory":"/work/app-wt/fix","initialInput":"Fix it."}'
while IFS= read -r line; do
  id=$(printf '%s' "$line" | sed -n 's/.*"id":\([0-9]*\).*/\1/p')
  kind=$(printf '%s' "$line" | sed -n 's/.*"kind":"\([a-z._]*\)".*/\1/p')
  decoder=$(printf '%s' "$line" | sed -n 's/.*"decoderId":"\([^"]*\)".*/\1/p')
  if [ -n "$trace" ] && [ -n "$decoder" ]; then
    printf '%s %s %s\n' "$$" "$kind" "$decoder" >> "$trace"
    case "$kind:$opened" in
      decoder.open:*) opened="$opened|$decoder|" ;;
      *"|$decoder|"*) ;;
      *)
        printf '%s not_found %s\n' "$$" "$decoder" >> "$trace"
        printf '{"kind":"core.failed","id":%s,"code":"decoder_not_found"}\n' "$id"
        continue ;;
    esac
  fi
  case "$kind" in
    core.command)
      case "$release:$line" in questions:*'"workspace.start"'*) [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports" ;; esac
      case "$release:$line" in
        *crash*) printf 'resident crashed\n' >&2; exit 1 ;;
        *fail*) printf '{"kind":"core.failed","id":%s,"code":"workspace_start_failed","stage":"workstream"}\n' "$id" ;;
        *'"workspace.list"'*)
          [ -n "$lists" ] && printf 'listed\n' >> "$lists"
          [ -n "$mute" ] && continue
          if [ -n "$late" ]; then
            late=""
            printf '{"kind":"core.failed","id":%s,"code":"list_failed"}\n' "$id"
            continue
          fi
          case "$release" in
            later) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["session.exited"],"laterCommands":["provider.list"]}}\n' "$id" ;;
            older) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[]}}\n' "$id" ;;
            rooms) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries"]}}\n' "$id" ;;
            naming) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","session.decoder"]}}\n' "$id" ;;
            closing) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","session.decoder","room.interrupted"]}}\n' "$id" ;;
            watching|unwatching|fragile) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","changes.watch"]}}\n' "$id" ;;
            ending) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries","turns.watch","session.stopped","decoder.stop_input","turns.ended","turns.unread","decoder.questions"]}}\n' "$id" ;;
            draining) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries","turns.watch","session.stopped","decoder.stop_input","turns.ended","turns.unwatch"]}}\n' "$id" ;;
            calling|uncalling|unsaving|mutestops) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries","turns.watch","session.stopped","decoder.stop_input"]}}\n' "$id" ;;
            numbering) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries","turns.watch","session.stopped","decoder.message_id","decoder.questions","message.read","decoder.pressed_at","core.notices","core.work_next"]}}\n' "$id" ;;
            numbers) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.deliveries","turns.watch","session.stopped","decoder.message_id"]}}\n' "$id" ;;
            joins) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","room.join"]}}\n' "$id" ;;
            continuing) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","room.join","session.continues"]}}\n' "$id" ;;
            claiming) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","room.join","session.continues","session.claimed"]}}\n' "$id" ;;
            renewing) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","room.join","session.continues","session.renews"]}}\n' "$id" ;;
            running) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","room.join","room.running"]}}\n' "$id" ;;
            signals) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","session.background","session.activity"]}}\n' "$id" ;;
            outgrown) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","session.command_outgrew"]}}\n' "$id" ;;
            questions) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.questions"]}}\n' "$id" ;;
            moving) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.stop_input","decoder.in_turn"]}}\n' "$id" ;;
            origins) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.peer_origin"]}}\n' "$id" ;;
            holds) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.peer_origin","decoder.held_answers"]}}\n' "$id" ;;
            senders) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.peer_origin","decoder.peer_sender"]}}\n' "$id" ;;
            resumes) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt","decoder.peer_origin","transcript.resume"]}}\n' "$id" ;;
            *) printf '{"kind":"core.result","id":%s,"result":{"workspaces":[],"commands":["workspace.start","workspace.list","repository.list","provider.list","session.exited","decoder.session","decoder.interrupt"]}}\n' "$id" ;;
          esac ;;
        *'"room.join"'*)
          [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
          printf '{"kind":"core.result","id":%s,"result":{"workspaceId":"wsp_1","sessionId":"0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c","agentId":"agt_arin","provider":"claude","resumed":true},"launch":%s}\n' "$id" "$launch" ;;
        older:*'"provider.list"'*) exit 1 ;;
        invalid:*'"provider.list"'*) printf '{"kind":"core.result","id":%s,"result":{"providers":[]}}\n' "$id" ;;
        *'"provider.list"'*) printf '{"kind":"core.result","id":%s,"result":{"providers":[{"provider":"claude","displayName":"Claude Code","capabilities":{"nativeConversation":true,"sessionIdBinding":true,"hooks":false,"mcp":false,"systemPromptFile":false,"resume":true},"conversationModes":["native","cli"],"preferredMode":"native","installed":true}],"defaultProvider":"claude"}}\n' "$id" ;;
        *) printf '{"kind":"core.result","id":%s,"result":{"workspaceId":"wsp_1","sessionId":"0b5f7d8e-4a1c-4c2e-9f3a-1d2e3f4a5b6c","provider":"claude"},"launch":%s}\n' "$id" "$launch" ;;
      esac ;;
    core.open)
      case "$release" in joins|continuing|claiming) [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports" ;; esac
      printf '{"kind":"core.failed","id":%s,"code":"workspace_not_found"}\n' "$id" ;;
    decoder.open)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$release:$line" in older:*'"sessionId"'*) exit 1 ;; esac
      case "$line" in *'"deliveries":true'*) routed="$routed|$decoder|" ;; esac
      case "$line" in *'"inTurn":true'*) [ -n "$trace" ] && printf '%s in_turn %s\n' "$$" "$decoder" >> "$trace" ;; esac
      case "$line" in
        *'"renews":true'*) printf '{"kind":"decoder.decoded","id":%s,"events":[],"settingsOutdated":true}\n' "$id" ;;
        *'"stopInput":true'*) printf '{"kind":"decoder.decoded","id":%s,"events":[],"stopInput":"c3RvcCBub3cK"}\n' "$id" ;;
        *) printf '{"kind":"decoder.decoded","id":%s,"events":[]}\n' "$id" ;;
      esac ;;
    changes.watch)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$release" in
        watching|fragile)
          printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id"
          printf '{"kind":"core.changed","list":"agents","projectId":"prj_1"}\n' ;;
        *) printf '{"kind":"core.failed","id":%s,"code":"command_unsupported"}\n' "$id" ;;
      esac ;;
    turns.watch)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$release" in
        calling|ending|draining|unsaving|mutestops|numbering|numbers)
          printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id"
          printf '{"kind":"core.turns","deliveries":[{"deliveryId":"call_pli_1_4","workspaceId":"wsp_1","agentId":"agt_arin","sessionId":null,"text":"Review the fix."}]}\n'
          [ "$release" = numbering ] && printf '{"kind":"core.notices","notices":[{"sessionId":"ses_said","code":"work_stop_unsaved","parameters":{"reason":"busy"},"createdAtMs":7}]}\n' ;;
        *) printf '{"kind":"core.failed","id":%s,"code":"command_unsupported"}\n' "$id" ;;
      esac ;;
    session.stopped)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$release" in
        calling|ending|draining|uncalling) printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id" ;;
        mutestops) ;;
        unsaving) printf '{"kind":"core.failed","id":%s,"code":"work_stop_unsaved"}\n' "$id" ;;
        *) exit 1 ;;
      esac ;;
    turns.ended)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      ended=turns.ended
      case "$line" in *'"unread":true'*) ended=turns.unread ;; esac
      case "$release:$ended" in ending:*|draining:turns.ended) ;; *) exit 1 ;; esac
      session=$(printf '%s' "$line" | sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p')
      [ -n "$trace" ] && printf '%s %s %s\n' "$$" "$ended" "$session" >> "$trace"
      printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id" ;;
    turns.unwatch)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      [ "$release" = draining ] || exit 1
      [ -n "$trace" ] && printf '%s turns.unwatch -\n' "$$" >> "$trace"
      printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id" ;;
    turns.report)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$release" in calling|numbering) ;; *) exit 1 ;; esac
      printf '{"kind":"core.result","id":%s,"result":{}}\n' "$id" ;;
    session.exited|session.command_outgrew)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      printf '{"kind":"core.result","id":%s,"result":{"status":"recorded"}}\n' "$id" ;;
    transcript.read)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$line" in
        *'"after":"gone"'*) printf '{"kind":"transcript.page","id":%s,"items":[],"complete":true,"afterLost":true}\n' "$id" ;;
        *'"after":"m1"'*) printf '{"kind":"transcript.page","id":%s,"items":[{"content":{"kind":"user_message","text":"after the mark"},"createdAtMs":6}],"complete":true,"resume":{"after":"m2","settled":0}}\n' "$id" ;;
        *'"resume":true'*) printf '{"kind":"transcript.page","id":%s,"items":[{"content":{"kind":"user_message","text":"from the terminal"},"createdAtMs":5}],"complete":true,"resume":{"after":"m1","settled":1}}\n' "$id" ;;
        *'"heldAnswers":true'*) printf '{"kind":"transcript.page","id":%s,"items":[{"content":{"kind":"agent_message","text":"The answer."},"createdAtMs":5},{"content":{"kind":"lervo_notice","code":"answer_held","parameters":{}},"createdAtMs":5}],"complete":true}\n' "$id" ;;
        *'"peerSender":true'*) printf '{"kind":"transcript.page","id":%s,"items":[{"content":{"kind":"peer_message","from":"Yuna","text":"Ship it.","origin":{"workspaceId":"wsp_room"},"fromAgentId":"agt_yuna"},"createdAtMs":5}],"complete":true}\n' "$id" ;;
        *'"peerOrigin":true'*) printf '{"kind":"transcript.page","id":%s,"items":[{"content":{"kind":"peer_message","from":"Yuna","text":"Ship it.","origin":{"workspaceId":"wsp_room"}},"createdAtMs":5}],"complete":true}\n' "$id" ;;
        *'"offset":0'*) printf '{"kind":"transcript.page","id":%s,"items":[{"content":{"kind":"user_message","text":"from the terminal"},"createdAtMs":5}],"complete":false}\n' "$id" ;;
        *) printf '{"kind":"transcript.page","id":%s,"items":[],"complete":true}\n' "$id" ;;
      esac ;;
    decoder.interrupt)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$release" in older) exit 1 ;; esac
      printf '{"kind":"decoder.decoded","id":%s,"events":[],"input":"c3RvcAo="}\n' "$id" ;;
    decoder.send)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      case "$line" in
        *'"text":"slow"'*)
          : > "$starts.asked"
          # A test that failed never lets it answer, so it stops waiting once the test is gone.
          while [ ! -e "$starts.answer" ] && kill -0 "$PPID" 2>/dev/null; do sleep 0.02; done ;;
      esac
      case "$line" in *'"deliveryId"'*)
        printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"peer_message","from":"Ciel","text":"hi"},"createdAtMs":1},{"kind":"status","event":"turn_started"}],"input":"aGkK"}\n' "$id"
        continue ;;
      esac
      printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"user_message","text":"hi"},"createdAtMs":1},{"kind":"status","event":"turn_started"}],"input":"aGkK"}\n' "$id" ;;
    message.read)
      case "$line" in
        *msg_0123456789abcdef01234567*) printf '{"kind":"core.result","id":%s,"result":{"text":"The whole message."}}\n' "$id" ;;
        *) printf '{"kind":"core.failed","id":%s,"code":"message_unknown"}\n' "$id" ;;
      esac ;;
    decoder.answer)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"user_message","text":"Blue"},"createdAtMs":4},{"kind":"status","event":"turn_started"}],"input":"Qmx1ZQo="}\n' "$id" ;;
    decoder.output)
      # Each output a process receives, as "<pid> <data>" beside the file of starts.
      [ -n "$starts" ] && printf '%s %s\n' "$$" "$(printf '%s' "$line" | sed 's/.*"data":"\([^"]*\)".*/\1/')" >> "$starts.outputs"
      case "$line" in *ZGllCg==*)
        if [ -n "$starts" ] && [ ! -e "$starts.died" ]; then : > "$starts.died"; exit 1; fi ;;
      esac
      case "$line" in
        # A core under load: it answers "slow" after a while, and "stuck" later than a test waits.
        *c2xvdwo=*) sleep 0.4; printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"agent_message","text":"slow"},"createdAtMs":8}]}\n' "$id"; continue ;;
        # Output whose first process ends after a read stopped waiting, without an answer; the
        # process that starts next answers it (Orin on #1184).
        *Z29uZQo=*)
          if [ -n "$starts" ] && [ ! -e "$starts.gone" ]; then : > "$starts.gone"; sleep 0.4; exit 1; fi
          printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"agent_message","text":"gone"},"createdAtMs":9}]}\n' "$id"; continue ;;
        # A turn's end that answers after a read stopped waiting for it (pli_809926fe).
        *bGF0ZQo=*) sleep 1; printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"status","event":"turn_finished"}]}\n' "$id"; continue ;;
        # Output the process fails to decode, as when the core lost it.
        # The second is the first with the start of another line behind it.
        *YnJva2VuCg==*|*YnJva2VuCmhh*) printf '{"kind":"core.failed","id":%s,"code":"decoding_failed"}\n' "$id"; continue ;;
        *c3R1Y2sK*) sleep 1; printf '{"kind":"decoder.decoded","id":%s,"events":[]}\n' "$id"; continue ;;
        *YXNrCg==*) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"question","text":"Which color?","choices":{"requestId":"req_1","questions":[{"question":"Which color?","header":"Color","multiSelect":false,"options":[{"label":"Red","description":""},{"label":"Blue","description":""}]}]}},"createdAtMs":3},{"kind":"status","event":"question_asked"}],"input":"YWxsb3cK"}\n' "$id"; continue ;;
        *c2VudGVuY2UK*) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"lervo_notice","code":"room_from_a_newer_core","parameters":{"waiting":3,"sentence":"3 messages wait for Sena."}},"createdAtMs":6}]}\n' "$id"; continue ;;
        *YmVzaWRlCg==*) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"item","content":{"kind":"lervo_notice","code":"room_from_a_newer_core","parameters":{},"sentence":"3 messages wait for Sena."},"createdAtMs":6}]}\n' "$id"; continue ;;
        *d29yawo=*) printf '{"kind":"decoder.decoded","id":%s,"events":[],"background":{"tasks":[{"id":"b1","kind":"command","description":"pnpm test --watch","startedAtMs":7}]},"activity":{"state":"retrying","attempt":4,"maxAttempts":10,"delayMs":30000}}\n' "$id"; continue ;;
        *ZmluaXNoCg==*) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"status","event":"turn_finished"}]}\n' "$id"; continue ;;
        *c3RyZWFtCg==*) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"start","content":{"kind":"agent_message","text":""},"createdAtMs":2}]}\n' "$id"; continue ;;
        *bWVudGlvbgo=*)
          case "$routed" in *"|$decoder|"*) ;; *) printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"status","event":"turn_finished"}]}\n' "$id"; continue ;; esac
          printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"status","event":"turn_finished"}],"deliveries":[{"deliveryId":"7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f","workspaceId":"wsp_1","agentId":"agt_arin","sessionId":null,"text":"[Lervo room] From Elio (Product Owner):\\n@Arin is it in seconds?"}]}\n' "$id"; continue ;;
      esac
      printf '{"kind":"decoder.decoded","id":%s,"events":[{"kind":"start","content":{"kind":"agent_message","text":""},"createdAtMs":2},{"kind":"delta","text":"ok"},{"kind":"finish"}]}\n' "$id" ;;
    decoder.close)
      [ -n "$reports" ] && printf '%s\n' "$line" >> "$reports"
      printf '{"kind":"decoder.decoded","id":%s,"events":[]}\n' "$id" ;;
    *) printf '{"kind":"decoder.decoded","id":%s,"events":[]}\n' "$id" ;;
  esac
done
[ -n "$trace" ] && printf '%s exit\n' "$$" >> "$trace"
exit 0
